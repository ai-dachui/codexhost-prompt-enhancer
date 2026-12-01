"""Desktop regression for the submit slot, quiet completion, and scoped undo."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
shared = runpy.run_path(str(ROOT / "test/composer-smoke.py"))


def workflow(page, other, url):
    page.goto(url)
    q = page.locator
    toolbar = q(".pe-widget")
    send, editor = q("#native-control"), q(".editor")
    enhance, bar = q("[data-action=enhance]"), q(".pe-result-bar")
    launcher = q("[data-wb=toggle]")
    def check_anchor():
        expect(toolbar).to_have_attribute("data-aligned", "")
        star, target = enhance.bounding_box(), send.bounding_box()
        assert 0 <= target["x"] - star["x"] - star["width"] <= 18
        assert abs(target["y"] + target["height"]/2 - star["y"] - star["height"]/2) <= 3
    def switch(session, text):
        page.evaluate("""([id,text])=>{
          document.querySelector('[data-above-composer-portal]').dataset.aboveComposerConversationId=id;
          document.querySelector('[data-response-annotation-conversation]').dataset.responseAnnotationConversation=id;
          const old=document.querySelector('.editor'), el=old.cloneNode(false);
          el.textContent=text;old.replaceWith(el);el.focus()
        }""", [session,text])
        page.wait_for_timeout(100)
    expect(enhance).to_be_visible()
    editor.fill("第一条，保留原始措辞。")
    for label in ("Steer","Queue","Resume","排队","引导本轮"):
        send.evaluate("""(el,label)=>{const b=el.cloneNode(true);b.ariaLabel=label;
          b.className='size-token-button-composer bg-composer-primary';el.replaceWith(b)}""",label)
        page.wait_for_timeout(80)
        check_anchor()
    # An ambiguous transition must not send the icon to the edge of the window.
    page.evaluate("""()=>{const el=document.querySelector('#native-control'), twin=el.cloneNode(true);
      twin.removeAttribute('id');twin.ariaLabel='Stop';twin.dataset.twin='';el.ariaLabel='Send';el.parentElement.after(twin)}""")
    expect(toolbar).to_have_attribute("data-inline-pending", "")
    expect(enhance).to_be_hidden()
    launcher.click();expect(q("[data-wb=run]")).to_be_visible();q("[data-wb=close]").click()
    q("[data-twin]").evaluate("el=>el.remove()")
    check_anchor()
    original=editor.inner_text()
    enhance.click();expect(editor).to_have_text("合成改写｜"+original)
    page.wait_for_timeout(160)
    expect(bar).to_be_hidden()
    other.goto(url);other.bring_to_front();other.locator(".editor").fill("独立窗口的草稿")
    page.bring_to_front();check_anchor()
    rewritten=editor.inner_text()
    switch("fixture-b","另一条会话的草稿")
    launcher.click();expect(q("[data-wb=restore-result]")).to_be_hidden();q("[data-wb=close]").click()
    switch("fixture-a","")
    editor.evaluate("el=>{el.textContent=''}")
    page.evaluate("value=>setTimeout(()=>document.querySelector('.editor').textContent=value,160)",rewritten)
    expect(editor).to_have_text(rewritten)
    # The editor normalizes DOM and restores a previous caret when it regains focus.
    editor.evaluate("""el=>{const p=document.createElement('p');p.textContent=el.textContent;el.replaceChildren(p);
      el.addEventListener('focus',()=>setTimeout(()=>{if(document.activeElement!==el)return;
        const r=document.createRange();r.setStart(el.firstChild.firstChild,0);r.setEnd(el.firstChild.firstChild,2);
        const s=getSelection();s.removeAllRanges();s.addRange(r)},20),{once:true})}""")
    launcher.click();q("[data-wb=restore-result]").click()
    expect(editor).to_have_text(original)
    expect(other.locator(".editor")).to_have_text("独立窗口的草稿")
    page.evaluate("pePrefs({showEnhanceSuccess:true})")
    enhance.click();expect(bar).to_contain_text("草稿已替换");expect(bar).to_be_visible()
    page.mouse.dblclick(220,160)
    expect(bar).to_be_hidden();launcher.click()
    q("[data-wb=show-result]").click();expect(q("[data-menu=result]")).to_be_visible()
    q("[data-action=dismiss]").click();expect(bar).to_be_hidden()
    launcher.click();q("[data-wb=restore-result]").click()
    expect(editor).to_have_text(original)
    enhance.click();expect(bar).to_contain_text("草稿已替换")
    editor.press("End");editor.press_sequentially(" keep")
    q("[data-action=undo]").click()
    expect(editor).to_have_text("合成改写｜"+original+" keep")
    expect(bar).to_contain_text("草稿已变动")


if __name__ == "__main__":
    markup=shared["HTML"].replace("{ get: async () => ({previewHistory:window.pe.preview}), onChange: () => () => {} }",
      """{get:async()=>({composerPlacement:'inline',previewHistory:false}),onChange:fn=>{
        const cb=e=>fn({composerPlacement:'inline',previewHistory:false,...e.detail});window.addEventListener('pe-preferences',cb);
        window.pePrefs=value=>window.dispatchEvent(new CustomEvent('pe-preferences',{detail:value}));
        return ()=>window.removeEventListener('pe-preferences',cb)}}""")
    shared["Handler"].do_GET.__globals__["HTML"]=markup
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(shared["Handler"],directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            b=pw.chromium.launch(channel="msedge",headless=True)
            context=b.new_context(viewport={"width":910,"height":640})
            workflow(context.new_page(),context.new_page(),f"http://127.0.0.1:{server.server_port}/fixture")
            b.close()
        print("Passed native primary action states, slot recovery, two windows, remounted session, quiet success, outside double click and guarded undo.")
    finally:
        server.shutdown();server.server_close()
