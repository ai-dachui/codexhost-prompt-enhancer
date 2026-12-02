"""Confirm Prompt++ sends only demonstrably current ChatGPT history."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
fixture = runpy.run_path(str(ROOT / "test/composer-smoke.py"))
html = fixture["HTML"]
html = html.replace(
    '<div data-app-action-timeline-scroll data-response-annotation-conversation="fixture-a">',
    '<main><section id="transcript" data-chatgpt-conversation-selection-target="fixture-a">',
)
html = html.replace('data-virtualized-turn','data-chatgpt-conversation-turn-id="turn-1"')
html = html.replace('data-local-conversation-user-anchor data-history-message-id="h1"','data-message-id="h1" data-message-author-role="user"')
html = html.replace('data-turn-key="a1"', 'data-message-id="a1" data-message-author-role="assistant"')
html = html.replace('<div class="composer" data-codex-composer-root>', '</section><form class="composer" data-chatgpt-composer>')
html = html.replace('class="editor" data-codex-composer', 'class="editor ProseMirror"')
html = html.replace('data-above-composer-conversation-id="fixture-a"', 'data-above-composer-conversation-id="chatgpt:fixture-a"')
html = html.replace('  </div>\n</div>\n<div id="host">','  </form>\n</main>\n<div id="host">')
html = html.replace('({previewHistory:window.pe.preview})','({previewHistory:false,useRecentChatHistory:true})')
html = html.replace('if (method === "getWorkspace") return', """if (method === "getWorkspace" && pe.waitForCatalog) {
      pe.waitForCatalog = false;
      await new Promise(resolve => { pe.resumeCatalog = resolve; });
    }
    if (method === "getWorkspace") return""")
fixture["Handler"].do_GET.__globals__["HTML"] = html


def enhance(page, draft, expected):
    baseline = page.evaluate("pe.calls.length")
    editor = page.locator(".editor")
    editor.fill(draft)
    page.locator("[data-action=enhance]").click()
    expect(editor).to_have_text("合成改写｜" + draft)
    assert page.evaluate("pe.calls.length") == baseline + 1
    request = page.evaluate("pe.calls.at(-1)")
    actual = [m["text"] for m in request.get("evidence", [])]
    assert actual == expected, (draft, actual, expected)


def set_state(page, session, transcript, owners, messages):
    page.evaluate("""([id,tag,owners,texts])=>{
      document.querySelector('[data-above-composer-portal]').dataset.aboveComposerConversationId='chatgpt:'+id;
      const region=document.querySelector('#transcript');
      if(tag)region.dataset.chatgptConversationSelectionTarget=tag;
      else region.removeAttribute('data-chatgpt-conversation-selection-target');
      const nodes=[...region.querySelectorAll('[data-message-id]')];
      nodes.forEach((message,i)=>{
        if(owners[i])message.dataset.chatgptSelectionConversationId=owners[i];
        else message.removeAttribute('data-chatgpt-selection-conversation-id');
        message.firstElementChild.textContent=texts[i];
      });
    }""", [session, transcript, owners, messages])


if __name__ == "__main__":
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(fixture["Handler"],directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(channel="msedge",headless=True)
            context=browser.new_context(viewport={"width":1000,"height":720})
            page=context.new_page()
            other=context.new_page()
            for tab in (page,other):
                tab.goto(f"http://127.0.0.1:{server.server_port}/fixture")
                tab.set_default_timeout(3500)
            a=["甲的合成提问","甲的合成回答"]
            b=["乙的合成提问","乙的合成回答"]
            set_state(page,"fixture-a","fixture-a",[None,None],a)
            assert page.locator("form[data-chatgpt-composer]").count()==1
            enhance(page,"甲会话草稿",a)
            set_state(page,"fixture-b",None,[None,None],a)
            enhance(page,"乙会话过渡态",[])
            set_state(page,"fixture-b","fixture-a",[None,None],a)
            enhance(page,"乙会话与旧消息区冲突",[])
            set_state(page,"fixture-b","fixture-b",["fixture-a","fixture-b"],[a[0],b[1]])
            enhance(page,"乙会话与单条消息冲突",[])
            set_state(page,"fixture-b",None,["fixture-b",None],[b[0],a[1]])
            enhance(page,"乙会话有一条未确认归属",[])
            set_state(page,"fixture-b",None,["fixture-b","fixture-b"],b)
            enhance(page,"乙会话完成挂载",b)
            set_state(other,"fixture-a","fixture-a",[None,None],a)
            enhance(other,"另一窗口的甲草稿",a)
            enhance(page,"回到乙的草稿",b)
            # Review a valid snapshot, then invalidate its ownership while the
            # widget is awaiting the catalog response before dispatch.
            page.locator("[data-wb=toggle]").click()
            page.locator("[data-tab-wb=settings]").click()
            page.locator(".pe-desktop-options details summary").click()
            expect(page.locator(".pe-history-row").first).to_contain_text(b[0])
            page.locator("[data-wb=close]").click()
            editor = page.locator(".editor")
            draft = "等待期间变化的乙草稿"
            editor.fill(draft)
            page.evaluate("pe.waitForCatalog = true")
            page.locator("[data-action=enhance]").click()
            page.wait_for_function("typeof pe.resumeCatalog === 'function'")
            set_state(page,"fixture-b",None,[None,None],a)
            page.evaluate("pe.resumeCatalog()")
            expect(editor).to_have_text("合成改写｜" + draft)
            assert not page.evaluate("pe.calls.at(-1).evidence")
            expect(page.locator("[data-wb=notice]")).to_contain_text("仅使用草稿")
            browser.close()
        print("ChatGPT history passed matching, transition, conflicting, partial, independent-window and catalog wait cases.")
    finally:
        server.shutdown()
        server.server_close()
