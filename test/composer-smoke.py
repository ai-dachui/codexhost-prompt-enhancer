"""Exercise the shipped widget in a Chromium DOM fixture with Desktop markers."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright

HTML = """<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<style>
  :root { --cx-page-text:#222;--cx-page-surface:white;--cx-page-bg:#f5f5f5;--cx-page-border:#aaa;
    --cx-page-accent:#3564ba;--cx-page-text-muted:#555;--cx-page-radius:6px; }
  body { margin:0; }
  .composer {position:fixed; left:12px; right:12px; bottom:16px; border:1px solid #aaa; padding:8px; }
  .editor { padding:6px; min-height:50px; }
  .row { height:36px; display:flex; align-items:center; justify-content:space-between; }
  .row button { width:60px; height:32px; }
</style>
<div data-app-action-timeline-scroll data-response-annotation-conversation="fixture-a">
  <div data-virtualized-turn>
    <div data-local-conversation-user-anchor data-history-message-id="h1"><div data-user-message-bubble>会话甲合成用户</div></div>
    <div data-turn-key="a1"><div data-local-conversation-final-assistant>会话甲合成回答</div></div>
  </div>
  <div class="composer" data-codex-composer-root>
    <div data-above-composer-portal data-above-composer-conversation-id="fixture-a"></div>
    <div class="editor" data-codex-composer contenteditable="true" role="textbox"></div>
    <div class="row">
      <div data-composer-leading-controls><button data-composer-navigation-target="add-context">附件</button></div>
      <div data-composer-trailing-controls style="display:flex;align-items:center;gap:6px"><button type="button" aria-label="语音">麦克风</button><span><button id="native-control" type="button" aria-label="发送">发送</button></span></div>
    </div>
  </div>
</div>
<div id="host"></div>
<script>
window.define=mod=>{const life=new AbortController();window.desktopLife=life;const dispose=mod.activate({
 signal:life.signal,dom:{mount:(n,anchor,method)=>anchor[method](n)},navigate:{openThread:async id=>{if(window.testOpenThread)await window.testOpenThread(id)}}
});life.signal.addEventListener('abort',dispose)};
</script><script src="/desktop.js"></script>
<script type="module">
import { mount } from "/widget/index.mjs";
const signal = new AbortController();
const exposed = document.querySelector("#host").attachShadow({mode:"open"});
const css = document.createElement("link");
css.rel = "stylesheet"; css.href = "/shared/style.css";
exposed.append(css);
const root = document.createElement("div");
exposed.append(root);
const calls = [];
let jobs = new Map();
window.pe = { calls, preview: true, release: [], delay: false, mockError: "", send: 0,
  dispose() {signal.abort()}, done(id) {jobs.get(id).held = false;} };
document.querySelector("#native-control").onclick = () => window.pe.send++;
mount(root, {
  hostTarget: "desktop", locale: "zh-CN", signal: signal.signal,
  onLocaleChange: () => () => {},
  storage: { get: async () => ({previewHistory:window.pe.preview}), onChange: () => () => {} },
  backend: { async invoke(method, params) {
    const pe = window.pe;
    if (method === "getWorkspace") return {ok:true,workspace:{defaultTemplateId:"light",templates:[
      {id:"light",name:"轻改",acceptsHistory:true},
      {id:"without",name:"无历史",acceptsHistory:false},
    ]}};
    if (method === "startEnhance") {
      calls.push(structuredClone(params));
      const id = String(calls.length);
      const usedHistory = !!params.evidence?.length;
      let text = "合成改写｜" + params.text;
      if (params.text.includes("reference")) {
        const pieces = JSON.parse(params.text.split("\\n\\n").at(-1));
        text = JSON.stringify(pieces.filter(x=>x.edit).map(x=>x.text.replace("原", "改")));
      }
      if (params.text.includes("破坏标记")) text = "模型漏掉了链接";
      jobs.set(id,{held:pe.delay,result:pe.mockError ? {ok:false,error:pe.mockError} : {ok:true,text,usedHistory}});
      return {ok:true,id};
    }
    if (method === "pollJob") {
      const job = jobs.get(params.id);
      return job.held ? {ok:true,state:"running"} : {ok:true,state:"done",result:job.result};
    }
    if (method === "releaseJob") pe.release.push(params.id);
    return {ok:true};
  }}
});
</script>
</html>"""


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}

    def do_GET(self):
        if self.path == "/fixture":
            payload = HTML.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.copyfile(BytesIO(payload), self.wfile)
        else:
            super().do_GET()

    def log_message(self, *_):
        pass


def workflow(page, other, url):
    page.goto(url)
    other.goto(url)
    widget = page.locator(".pe-widget")
    editor = page.locator(".editor")
    enhance = widget.locator("[data-action=enhance]")
    expect(widget).to_have_attribute("data-aligned", "")
    toolbar = widget.locator(".pe-toolbar")
    expect(toolbar.locator("button:visible")).to_have_count(1)
    expect(toolbar.locator(".pe-trigger-label")).to_be_hidden()
    expect(toolbar.locator(".pe-rail-glyph svg")).to_be_visible()
    expect(enhance).to_have_accessible_name("Prompt 增强")
    assert toolbar.bounding_box()["width"] == 34
    slot=page.locator("[data-pe-submit-space]")
    expect(slot).to_have_count(1)
    bounds=slot.bounding_box();send=page.locator("#native-control").bounding_box()
    assert bounds["x"]+bounds["width"]<=send["x"]+1
    assert page.locator("[aria-label=语音]").bounding_box()["x"]<bounds["x"]
    page.set_viewport_size({"width": 128, "height": 460})
    expect(widget).not_to_have_attribute("data-aligned", "")
    page.set_viewport_size({"width": 900, "height": 620})
    expect(widget).to_have_attribute("data-aligned", "")
    launcher = page.locator(".pe-workbench > [data-wb=toggle]")
    expect(launcher).to_be_visible()
    options = page.locator("[data-rail-options]")
    box = options.locator("[data-action=context]")
    def open_options():
        launcher.click()
        page.locator("[data-tab-wb=settings]").click()
    history = options.locator(".pe-history-row input")
    editor.fill("合成草稿")
    open_options()
    box.check()
    page.locator("[data-wb=close]").click()
    expect(launcher).to_be_focused()
    enhance.click()
    expect(history).to_have_count(2)
    assert page.evaluate("pe.calls.length") == 0
    history.first.uncheck()
    enhance.click()
    expect(editor).to_contain_text("合成改写")
    assert page.evaluate("pe.calls[0].evidence") == [{"role": "assistant", "text": "会话甲合成回答"}]

    expect(widget.locator(".pe-result-bar")).to_be_hidden()
    launcher.click()
    page.locator("[data-wb=restore-result]").click()
    expect(editor).to_have_text("合成草稿")
    open_options()
    if not options.locator("details").evaluate("el=>el.open"):
        options.locator("details summary").click()
    history.last.uncheck()
    enhance.click()
    expect(editor).to_contain_text("合成改写")
    assert "evidence" not in page.evaluate("pe.calls[1]")
    assert other.evaluate("pe.calls.length") == 0

    # Changing a reviewed history item requires a new check and keeps exclusions.
    page.locator("[data-local-conversation-final-assistant]").evaluate("el => { el.textContent += ' 更新'; }")
    enhance.click()
    expect(widget.locator(".pe-result-bar")).to_contain_text("已加载的历史有变化")
    assert page.evaluate("pe.calls.length") == 2
    expect(history.first).not_to_be_checked()

    templates = options.locator("[data-action=templates]")
    templates.click()
    options.locator('[data-catalog] input[value="without"]').check()
    enhance.click()
    expect(widget.locator(".pe-result-bar")).to_contain_text("本次模板不附带聊天历史")
    request = page.evaluate("pe.calls[2]")
    assert request["template"] == {"kind": "saved", "id": "without"}
    assert "evidence" not in request
    expect(templates).to_have_attribute("data-active", "")

    # A session ID change on the same editor resets history, template and old result.
    page.evaluate("""() => {
      document.querySelector("[data-above-composer-portal]").dataset.aboveComposerConversationId="fixture-b";
      document.querySelector("[data-app-action-timeline-scroll]").dataset.responseAnnotationConversation="fixture-b";
    }""")
    expect(box).to_be_checked()
    expect(templates).to_have_attribute("data-active", "")
    expect(widget.locator("[data-action=result]")).to_be_hidden()

    editor.fill("合成取消草稿")
    page.evaluate("pe.delay = true")
    enhance.click()
    expect(enhance).to_have_accessible_name("取消增强")
    expect(enhance.locator("svg")).to_be_hidden()
    page.wait_for_function("pe.calls.length===4")
    enhance.click()
    page.wait_for_function("pe.release.includes('4')")
    page.evaluate("pe.done('4')")
    expect(editor).to_have_text("合成取消草稿")

    editor.fill("先写这一句")
    enhance.click()
    page.wait_for_function("pe.calls.length===5")
    editor.press("End")
    editor.press_sequentially(" keep")
    page.evaluate("pe.done('5');pe.delay=false")
    expect(widget.locator(".pe-result-bar")).to_contain_text("已有变动")
    expect(editor).to_have_text("先写这一句 keep")

    editor.fill("破坏标记 https://example.org/fixture")
    enhance.click()
    expect(widget.locator(".pe-result-bar")).to_contain_text("未保留引用标记")
    expect(editor).to_contain_text("破坏标记 https://example.org/fixture")

    editor.evaluate("""el=> {
      el.innerHTML = '<p>原甲 <span agent-mention-path="/skills/synthetic/SKILL.md" contenteditable="false">Skill</span> 原乙 <a href="https://example.org/fixture">Fixture</a> 原丙</p>';
      pe.atoms = [el.querySelector("span"),el.querySelector("a")];
    }""")
    enhance.click()
    expect(editor).to_contain_text("改丙")
    assert page.evaluate("pe.atoms.every(node=>node.isConnected)")
    expect(widget.locator(".pe-result-bar")).to_be_hidden()
    launcher.click()
    page.locator("[data-wb=restore-result]").click()
    expect(editor).to_contain_text("原丙")
    assert page.evaluate("pe.atoms.every(node=>node.isConnected)")
    assert page.evaluate("pe.send") == 0
    page.evaluate("pe.dispose()")
    expect(widget).to_have_count(0)
    print("Desktop-shaped Chromium fixture: alignment/fallback, session/history isolation, exclude all, cancellation, stale draft, reference nodes/undo, cleanup passed")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", nargs="?", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    global HTML
    HTML = HTML.replace("get: async () => ({previewHistory:window.pe.preview}), onChange: () => () => {}",
                        "get:async()=>({previewHistory:pe.preview,...(pe.preferences||{})}),set:async v=>{pe.preferences=v;pe.listener?.(v)},onChange:f=>{pe.listener=f;return ()=>{}}")
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=args.source))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 900, "height": 620})
            other = browser.new_page()
            workflow(page, other, f"http://127.0.0.1:{server.server_port}/fixture")
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
