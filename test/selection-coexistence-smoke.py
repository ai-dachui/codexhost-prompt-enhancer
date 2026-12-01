"""Run both installed selection surfaces against synthetic desktop messages."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
fixture = runpy.run_path(str(ROOT / "test/composer-smoke.py"))


def run(page, url, peer_bundle, mode, y, x):
    markup = fixture["HTML"]
    if mode == "chatgpt":
        markup = markup.replace('<div data-app-action-timeline-scroll data-response-annotation-conversation="fixture-a">',
                                '<main><div data-chatgpt-conversation-selection-target="fixture-a">')
        markup = markup.replace('data-virtualized-turn', 'data-chatgpt-conversation-turn="true" data-chatgpt-conversation-turn-id="turn-a"')
        markup = markup.replace('data-local-conversation-user-anchor data-history-message-id="h1"',
                                'data-message-id="h1" data-message-author-role="user"')
        markup = markup.replace('data-user-message-bubble', 'data-message-content')
        markup = markup.replace('data-turn-key="a1"', 'data-message-author-role="assistant" data-message-id="a1"')
        markup = markup.replace('<div class="composer" data-codex-composer-root>', '</div><form class="composer" data-chatgpt-composer>')
        markup = markup.replace('class="editor" data-codex-composer', 'class="editor ProseMirror"')
        markup = markup.replace('data-above-composer-conversation-id="fixture-a"', 'data-above-composer-conversation-id="chatgpt:fixture-a"')
        markup = markup.replace('  </div>\n</div>\n<div id="host">', '  </form>\n</main>\n<div id="host">')
    page.route("**/fixture", lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=markup))
    page.goto(url)
    page.locator(".pe-widget").wait_for()
    # Only replace the package entrypoint in this test document. Use the installed
    # second-brain favorite UI, its CSS, settling timers and actual placement code.
    start = peer_bundle.index("  define({", peer_bundle.index("// src/desktop/entry.ts"))
    script = peer_bundle[:start] + """
      window.startPeer=()=>startFavorites({
        doc:document,surface:"desktop",mount:node=>{document.body.append(node);return ()=>node.remove()},
        invoke:async(name,params)=>{if(name==="favorites.add")window.peerSaved=params.text;return {added:true}}
      },{current:()=>"fixture-a",subscribe:()=>()=>{}});
    })();"""
    page.add_script_tag(content=script)
    page.evaluate("""([y,x])=>{
      const msg=document.querySelector('[data-user-message-bubble],[data-message-content]');
      msg.dataset.messageId="h1";msg.style.cssText='position:fixed;z-index:2;top:'+y+'px;left:'+x+'px';
      msg.textContent='测试标准';
      window.selectSample=()=>{const r=document.createRange();r.selectNodeContents(msg);
        const s=getSelection();s.removeAllRanges();s.addRange(r)};
      window.stopPeer=startPeer();selectSample()
    }""", [y,x])
    ours, peer = page.locator(".pe-lib-star"), page.locator("[data-codexhost-mainline-favorites] button.fav")
    expect(ours).to_be_visible()
    expect(peer).to_be_visible()

    def check_positions():
        a,b=ours.bounding_box(),peer.bounding_box()
        assert a and b
        gaps=[a["x"]-b["x"]-b["width"],b["x"]-a["x"]-a["width"],
              a["y"]-b["y"]-b["height"],b["y"]-a["y"]-a["height"]]
        assert max(gaps)>=4, (mode,y,x,a,b)
        for loc in [ours,peer]:
            assert loc.evaluate("""el=>{const r=el.getBoundingClientRect();
                return [[.2,.5],[.5,.5],[.8,.5]].every(([x,y])=>{
                  const hit=el.getRootNode().elementFromPoint(r.x+r.width*x,r.y+r.height*y);
                  return hit===el||el.contains(hit)})}""")
            loc.click(trial=True,timeout=2000)

    page.wait_for_timeout(650)  # Includes the peer's two delayed geometry updates.
    check_positions()
    peer.click()
    assert page.evaluate("window.peerSaved")=="测试标准"
    expect(ours).to_be_visible()
    ours.click()
    expect(page.locator("[data-wb=notice]")).to_contain_text("已存入")
    page.evaluate("stopPeer(); selectSample()")
    expect(peer).to_have_count(0)
    expect(ours).to_be_visible()
    page.evaluate("window.stopPeer=startPeer();document.dispatchEvent(new Event('selectionchange'))")
    expect(peer).to_be_visible()
    page.wait_for_timeout(650)
    check_positions()
    page.keyboard.press("Escape")
    expect(ours).to_be_hidden()
    expect(peer).to_be_hidden()


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--second-brain",type=Path,required=True,help="Installed second-brain v0.11.0 desktop.js")
    bundle=parser.parse_args().second_brain.read_text(encoding="utf-8")
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(fixture["Handler"],directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(channel="msedge",headless=True)
            for mode in ("codex","chatgpt"):
                for w,y,x in [(820,180,90),(320,2,235),(320,445,235)]:
                    print(mode,w,y,x,flush=True)
                    page=browser.new_page(viewport={"width":w,"height":474})
                    try:run(page,f"http://127.0.0.1:{server.server_port}/fixture",bundle,mode,y,x)
                    finally:page.close()
            browser.close()
        print("Passed both selection buttons in Codex and ChatGPT fixtures (middle, top-right, bottom-right).")
    finally:
        server.shutdown();server.server_close()
