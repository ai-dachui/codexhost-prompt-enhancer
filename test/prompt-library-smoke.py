"""Exercise the shipped desktop widget and library page with synthetic messages and real local RPC handlers."""
from functools import partial
from http.server import ThreadingHTTPServer
import json
import re
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
smoke = runpy.run_path(str(ROOT / "test/composer-smoke.py"))
Provider = runpy.run_path(str(ROOT / "test/web-smoke.py"))["Provider"]
rpc = """async (method, params) => (await fetch('/rpc',{method:'POST',body:JSON.stringify({method,params})})).json()"""
storage = """{get:async()=>JSON.parse(localStorage.getItem('fixture-prefs')||'{}'),
set:async value=>{const next={...JSON.parse(localStorage.getItem('fixture-prefs')||'{}'),...value};localStorage.setItem('fixture-prefs',JSON.stringify(next));window.dispatchEvent(new Event('fixture-prefs'));},
onChange:fn=>{const f=()=>fn(JSON.parse(localStorage.getItem('fixture-prefs')||'{}'));window.addEventListener('storage',f);window.addEventListener('fixture-prefs',f);return()=>{window.removeEventListener('storage',f);window.removeEventListener('fixture-prefs',f)}}}"""
page_html = """<!doctype html><meta charset=utf-8><link rel=stylesheet href=/shared/style.css><div id=root></div>
<script type=module>import {mount} from '/page/index.mjs';mount(document.querySelector('#root'),{
 locale:'zh-CN',hostTarget:'desktop',signal:new AbortController().signal,onLocaleChange:()=>()=>{},
 storage:STORAGE,backend:{invoke:RPC}})</script>""".replace("RPC", rpc).replace("STORAGE",storage)
node = """
import {activate} from './backend/index.mjs';import {createInterface} from 'node:readline';
const methods=new Map();const stop=activate({dataDir:process.argv[1],readSettings:async()=>({}),handle:(k,f)=>methods.set(k,f)});
for await(const line of createInterface({input:process.stdin})) {
 try {const {method,params}=JSON.parse(line);console.log(JSON.stringify(await methods.get(method)(params||{})));}
 catch{console.log(JSON.stringify({ok:false,error:'fixtureError'}))}
}
stop();
"""

def main():
    with TemporaryDirectory(prefix="pe-lib-rpc-") as directory:
        process = subprocess.Popen(["node", "--input-type=module", "-e", node, directory], cwd=ROOT,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        lock = Lock()
        class Handler(smoke["Handler"]):
            def do_GET(self):
                if self.path == "/page":
                    data = page_html.encode()
                    self.send_response(200); self.send_header("Content-Type","text/html; charset=utf-8")
                    self.end_headers(); self.wfile.write(data)
                else:
                    super().do_GET()
            def do_POST(self):
                if self.path != "/rpc":
                    self.send_error(404); return
                data = self.rfile.read(int(self.headers["Content-Length"])).decode()
                with lock:
                    process.stdin.write(data + "\n"); process.stdin.flush()
                    response = process.stdout.readline().encode()
                self.send_response(200); self.send_header("Content-Type","application/json; charset=utf-8")
                self.end_headers(); self.wfile.write(response)
        html = smoke["HTML"].replace("const pe = window.pe;", "return await (" + rpc + ")(method,params); const pe=window.pe;")
        html = html.replace("{ get: async () => ({previewHistory:window.pe.preview}), onChange: () => () => {} }",storage)
        # Use native desktop markers on a local URL. Composer is a sibling of the transcript.
        html = html.replace('<div data-app-action-timeline-scroll data-response-annotation-conversation="fixture-a">',
                            '<aside style="position:fixed;width:185px;height:100vh">Sidebar</aside><main style="margin-left:200px"><div data-chatgpt-conversation-selection-target="fixture-a">')
        html = html.replace('<div data-virtualized-turn>', '<div data-chatgpt-conversation-turn="true" data-chatgpt-conversation-turn-id="turn-1">')
        html = html.replace('data-local-conversation-user-anchor data-history-message-id="h1"', 'data-message-author-role="user" data-message-id="h1"')
        html = html.replace('data-turn-key="a1"', 'data-message-author-role="assistant" data-message-id="a1"')
        html = html.replace('<div class="composer" data-codex-composer-root>', '</div><form class="composer" data-chatgpt-composer style="left:210px">')
        html = html.replace('class="editor" data-codex-composer', 'class="editor ProseMirror"').replace('  </div>\n</div>\n<div id="host">','  </form>\n</main>\n<div id="host">')
        html = html.replace('data-above-composer-conversation-id="fixture-a"','data-above-composer-conversation-id="chatgpt:fixture-a"')
        smoke["Handler"].do_GET.__globals__["HTML"] = html
        server=ThreadingHTTPServer(("127.0.0.1",0), partial(Handler,directory=str(ROOT)))
        Thread(target=server.serve_forever,daemon=True).start()
        provider=Provider()
        try:
            with sync_playwright() as driver:
                browser=driver.chromium.launch(channel="msedge",headless=True)
                ctx=browser.new_context(viewport={"width":1060,"height":760})
                library=ctx.new_page(); chat=ctx.new_page()
                errors=[]
                for tab in (library, chat):
                    tab.on("pageerror",lambda error:errors.append(str(error)))
                    tab.set_default_timeout(6000)
                origin=f"http://127.0.0.1:{server.server_port}"
                library.goto(origin+"/page")
                library.locator("#pe-library-tab").click()
                panel=library.locator("#pe-library-view")
                expect(panel.locator("[data-count]")).to_contain_text("0 条")
                panel.locator("[data-add]").click()
                panel.locator("[data-body]").fill("检查 SQL{{draft}}")
                panel.locator("button[type=submit]").click()
                expect(panel.locator("[data-name]")).to_have_text("检查 SQL{{draft}}")

                chat.goto(origin+"/fixture")
                q=chat.locator
                ticks=q("[data-wb=anchors] .pe-wb-anchor button:first-child")
                card_mark=q("[data-wb=preview-mark]")
                def check_counts(total,loaded):
                    expect(q("[data-wb=coverage] strong")).to_have_text(re.compile(fr"^{total} (条消息|个位置)$"))
                    expect(q("[data-wb=coverage] span")).to_have_text(f"当前已加载 {loaded}")
                def check_tick_order(labels):
                    expect(ticks).to_have_text([str(i+1) for i in range(len(labels))])
                    for i,label in enumerate(labels):
                        expect(ticks.nth(i)).to_have_attribute("aria-label",re.compile(re.escape(label)+"$"))
                reply=ctx.request.post(origin+"/rpc",data={"method":"saveConfig","params":{
                    "expectedRevision":0,"baseUrl":provider.endpoint,"model":"fixture-model"}})
                assert reply.json()["ok"]
                editor=q(".editor")
                editor.fill("请帮我规划学习顺序")
                q("[data-action=enhance]").click()
                expect(editor).to_have_text("合成改写完成")
                expect(q(".pe-result-bar")).to_be_hidden()
                q("[data-wb=toggle]").click()
                q("[data-wb=restore-result]").click()
                expect(editor).to_have_text("请帮我规划学习顺序")
                assert chat.evaluate("window.pe.send")==0
                toggle=q("[data-wb=toggle]")
                expect(toggle).to_be_visible()
                expect(toggle).to_have_count(1)
                runpy.run_path(str(ROOT/"test/compact-picker-case.py"))["check_picker"](chat,ctx,origin)
                for width in (1060, 375):
                    chat.set_viewport_size({"width":width,"height":760})
                    box=toggle.bounding_box()
                    assert 0 < width-box["x"]-box["width"] <= 20
                    toggle.click()
                    drawer=q("[data-wb=panel]").bounding_box()
                    assert drawer["x"] >= 0 and drawer["x"]+drawer["width"] < box["x"]
                    chat.keyboard.press("Escape")
                    expect(toggle).to_be_focused()
                chat.set_viewport_size({"width":1060,"height":760})
                expect(q("[data-wb=panel]")).to_be_hidden()
                portal=q("[data-above-composer-portal]")
                portal.evaluate("el=>el.setAttribute('data-above-composer-conversation-id','chatgpt:another-chat')")
                toggle.click()
                q("[data-tab-wb=chat]").click()
                expect(q("[data-pane-wb=chat]")).to_be_visible()
                expect(q("[data-wb=anchors] button")).to_have_count(0)
                q("[data-wb=close]").click()
                expect(q("[data-action=history]")).to_be_hidden()
                portal.evaluate("el=>el.setAttribute('data-above-composer-conversation-id','chatgpt:fixture-a')")
                expect(toggle).to_be_visible()
                bubble=q("[data-user-message-bubble]")
                bubble.evaluate("""el=>{el.textContent='前段 只收藏这一句 后段';const r=document.createRange();r.setStart(el.firstChild,3);r.setEnd(el.firstChild,9);const s=getSelection();s.removeAllRanges();s.addRange(r);}""")
                q(".pe-lib-star").click()
                expect(q("[data-wb=notice]")).to_contain_text("已存入")
                panel.locator("[data-query]").fill("只收藏")
                expect(panel.locator("[data-entry]")).to_have_count(1)
                panel.locator("[data-entry]").click()
                expect(panel.locator("[data-full]")).to_have_text("只收藏这一句")
                expect(panel.locator("[data-quote]")).to_have_text("只收藏这一句")
                panel.locator("[data-edit-title]").fill("证据核对")
                panel.locator("[data-edit-body]").fill("把结论写成三列。")
                panel.locator("[data-tags]").fill("分析，审稿")
                panel.locator("[data-pin]").click()
                expect(panel.locator("[data-save-status]")).to_have_text("已自动保存")
                panel.locator("[data-query]").fill("分析 三列")
                expect(panel.locator("[data-entry]")).to_have_count(1)
                expect(panel.locator("[data-entry]")).to_contain_text("证据核对")
                expect(panel.locator("[data-quote]")).to_have_text("只收藏这一句")
                panel.locator("[data-tag=审稿]").click()
                expect(panel.locator("[data-tag=审稿]")).to_have_attribute("aria-pressed","true")
                panel.locator("[data-tag='']").click()
                q("[data-wb=toggle]").click();q("[data-tab-wb=library]").click()
                quick=q("[data-pane-wb=library]")
                quick.locator("[data-query]").fill("审稿")
                quick.locator("[data-entry]").click()
                expect(quick.locator("[data-name]")).to_have_text("证据核对")
                quick.locator("[data-reveal]").click()
                expect(q("[data-wb=panel]")).to_be_hidden()
                assert chat.evaluate("CSS.highlights.get('cx-personal-prompt-source').values().next().value.toString()")== "只收藏这一句"

                editor=q(".editor"); editor.fill("前后")
                editor.evaluate("""el=>{el.focus();const r=document.createRange();r.setStart(el.firstChild,1);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r);}""")
                toggle.click()
                q("[data-tab-wb=settings]").click()
                q("[data-action=insert-prompt]").click()
                picker=q(".pe-wb-panel .pe-library")
                picker.locator("[data-query]").fill("sql")
                expect(picker.locator("[data-preview]")).to_be_hidden()
                expect(picker.locator("[data-entry]")).to_contain_text("检查 SQL")
                picker.locator("[data-query]").press("Enter")
                expect(editor).to_have_text("前检查 SQL{{draft}}后")
                q("[data-wb=undo]").click();expect(editor).to_have_text("前后")

                # Editing after opening the picker must invalidate its captured insertion.
                q("[data-wb=close]").click()
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=library]").click()
                picker.locator("[data-query]").fill("sql")
                picker.locator("[data-entry]").click()
                editor.fill("新的原稿")
                picker.locator("[data-insert]").click()
                expect(editor).to_have_text("新的原稿")
                expect(picker.locator("[data-status]")).to_contain_text("核对草稿")

                while not q("[data-tab-wb=chat]").is_visible(): q("[data-wb=back]").click()
                q("[data-tab-wb=chat]").click()
                q("[data-wb=options] summary").first.click()
                q("[data-pick]").click()
                boxes=q("[data-choices] input")
                boxes.nth(0).check();boxes.nth(1).check();boxes.nth(0).uncheck()
                expect(q("[data-save]")).to_contain_text("1 条")
                q("[data-save]").click()
                expect(q("[data-picking]")).to_be_hidden()
                # A range across two messages opens an opt-out preview before persistence.
                q("[data-wb=close]").click()
                bubble.evaluate("""el=>{const end=document.querySelector('[data-local-conversation-final-assistant]').firstChild;
                    const r=document.createRange();r.setStart(el.firstChild,3);r.setEnd(end,2);
                    const s=getSelection();s.removeAllRanges();s.addRange(r);}""")
                q(".pe-lib-star").click()
                expect(q("[data-staged] input")).to_have_count(2)
                expect(q("[data-save]")).to_contain_text("2 条")
                q("[data-stop]").click()
                panel.locator("[data-query]").fill("")
                expect(panel.locator("[data-count]")).to_contain_text("3 条")
                q(".pe-wb-meter summary").click()
                q("[data-wb=count]").click()
                expect(q("[data-wb=meter]")).to_contain_text("o200k_base")
                ticks.first.focus()
                card_mark.click()
                expect(card_mark).to_have_attribute("aria-pressed","true")

                expect(q("[data-tab-wb=folders]")).to_have_count(0)

                # Switch modes in one document with colliding chat/message IDs.
                # Keep the widget mounted, as the desktop host does during navigation.
                source=smoke["HTML"]
                codex=source[source.index("<div data-app-action-timeline-scroll"):source.index('<div id="host">')]
                chat.evaluate("""markup=>{
                    window.previousChat=document.querySelector('main');
                    const wrapper=document.createElement('main');
                    wrapper.innerHTML=markup;previousChat.replaceWith(wrapper);
                }""",codex)
                expect(q("[data-wb=panel]")).to_be_hidden()
                expect(q("[data-wb=toggle]")).to_have_count(1)
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=library]").click()
                picker.locator("[data-query]").fill("审稿")
                expect(picker.locator("[data-entry]")).to_have_count(1)
                while not q("[data-tab-wb=chat]").is_visible(): q("[data-wb=back]").click()
                q("[data-tab-wb=chat]").click()
                anchors=q("[data-wb=anchors]")
                expect(q("[data-map-view=messages]")).to_be_hidden()
                expect(q("[data-map-view=questions]")).to_be_visible()
                check_tick_order(["会话甲合成用户"])
                ticks.last.focus()
                expect(card_mark).to_have_attribute("aria-pressed","false")
                card_mark.click()
                expect(card_mark).to_have_attribute("aria-pressed","true")
                # A portaled native rail knows question ids even when just two bodies
                # are mounted. A second, unrelated rail must never receive the click.
                chat.evaluate("""()=>{
                    document.querySelector('[data-local-conversation-user-anchor]').dataset.contentSearchUnitKey='ref-50';
                    for(const prefix of ['other','ref']){
                      const rail=document.createElement('div');rail.dataset.threadUserMessageNavigationRailList='';
                      rail.style.cssText='position:fixed;left:10px;top:60px;width:22px;height:400px;overflow:auto';
                      for(let i=1;i<=64;i++){
                        const b=document.createElement('button');b.type='button';
                        b.dataset.threadUserMessageNavigationItemId=prefix+'-'+i;
                        b.setAttribute('aria-label','Jump to user message '+i);b.textContent='–';
                        b.onclick=()=>window.nativeJump=b.dataset.threadUserMessageNavigationItemId;
                        // Same accessible association used by the native portal. Simulate
                        // delayed previews without exposing the fixture's data to the plugin.
                        let pending;
                        b.onpointerover=()=>{
                          clearTimeout(pending);
                          pending=setTimeout(()=>{
                            const id='preview-'+prefix+'-'+i;
                            document.getElementById(id)?.remove();
                            const tip=document.createElement('div');tip.id=id;tip.setAttribute('role','tooltip');
                            const card=document.createElement('div');card.dataset.threadUserMessageNavigationTooltipPreview='';
                            const h=document.createElement('div'),title=document.createElement('span');
                            const prompts=['怎样确认这次学习的目标？','这次版本验收还有哪些项目要核对？','把验证结果整理成一段更新说明。'];
                            const answers=['先确定练习结束后要完成的任务，再列出判断完成的条件。','先检查提问和回答是否属于同一轮，再用一条超过一屏的回答核对跳转落点。','写清用户能看到的变化，最后单列还需要实机确认的项目。'];
                            title.className='line-clamp-1';title.textContent=prompts[i-1]||'问题 '+i+'：怎样验证学习目标？';h.append(title);
                            const ans=document.createElement('p');ans.className='line-clamp-3';ans.textContent=answers[i-1]||'回答 '+i+'：先写出可以观察的验收条件。';
                            card.append(h,ans);tip.append(card);document.body.append(tip);
                            b.setAttribute('aria-describedby',id);
                          },i===2?220:30);
                        };
                        b.onpointerout=()=>{clearTimeout(pending);document.getElementById('preview-'+prefix+'-'+i)?.remove();b.removeAttribute('aria-describedby');};
                        if(i===50)b.setAttribute('aria-current','true');
                        rail.append(b);
                      }
                      document.body.append(rail);
                    }
                }""")
                expect(q("[data-wb=coverage] strong")).to_have_text("64 条提问")
                expect(anchors.locator(".pe-wb-anchor")).to_have_count(64)
                for ordinal,prompt,answer in [(1,"怎样确认这次学习的目标","先确定练习"),(2,"这次版本验收还有哪些项目要核对","先检查提问"),(3,"把验证结果整理成一段更新说明","写清用户能看到的变化")]:
                    marker=anchors.locator(f'[data-key="rail:ref-{ordinal}"] button').first
                    marker.hover()
                    expect(q("[data-wb=preview-question]")).to_contain_text(prompt)
                    expect(q("[data-wb=preview-answer]")).to_contain_text(answer)
                assert chat.evaluate("window.nativeJump===undefined")
                distant=anchors.locator('[data-key="rail:ref-58"]')
                distant.locator("button").first.focus()
                expect(q("[data-wb=preview-question]")).to_contain_text("问题 58：")
                q("[data-wb=preview-mark]").click()
                q("[data-map-view=bookmarks]").click()
                expect(q("[data-wb=mark-count]")).to_have_text("2")
                expect(anchors.locator(".pe-wb-anchor")).to_have_count(2)
                anchors.locator('[data-key="rail:ref-58"] button').first.click()
                assert chat.evaluate("window.nativeJump")=="ref-58"
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=chat]").click()
                q("[data-map-view=questions]").click()
                anchors.locator('[data-key="rail:ref-50"] button').first.click()
                expect(q("[data-wb=panel]")).to_be_hidden()
                chat.evaluate("()=>document.querySelector('main').replaceWith(previousChat)")
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=chat]").click()
                expect(anchors.get_by_role("button",name="ChatGPT 会话甲合成回答")).to_be_visible()
                expect(q("[data-wb=mark-count]")).to_have_text("1")
                ticks.first.focus()
                expect(q("[data-wb=preview-question]")).to_contain_text("只收藏这一句")
                expect(card_mark).to_have_attribute("aria-pressed","true")

                # Installed direct-render Chat: Codex-named composer wrapper, typed
                # Chat portal and a plain parent around native Chat turn rows.
                chat.evaluate("""()=>{
                    const main=document.querySelector('main'), transcript=main.firstElementChild;
                    transcript.removeAttribute('data-chatgpt-conversation-selection-target');
                    const form=main.querySelector('form'), root=document.createElement('div');
                    root.setAttribute('data-codex-composer-root','');root.className='composer';
                    root.append(...form.childNodes);form.replaceWith(root);
                    root.querySelector('.editor').setAttribute('data-codex-composer','');
                    const last=document.createElement('div');last.setAttribute('data-chatgpt-conversation-turn-id','card-only');
                    last.style.marginTop='1400px';last.innerHTML='<article>图文练习卡</article>';transcript.append(last);
                }""")
                expect(q("[data-wb=panel]")).to_be_hidden()
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=chat]").click()
                check_counts(3,3)
                expect(anchors.get_by_role("button",name="ChatGPT 会话甲合成回答")).to_be_visible()
                ticks.first.focus()
                expect(card_mark).to_have_attribute("aria-pressed","true")
                anchors.get_by_role("button",name="对话回合 图文练习卡").click()
                expect(q("[data-chatgpt-conversation-turn-id=card-only]")).to_be_in_viewport()
                # A conflicting transcript must not be silently filed under the portal's chat.
                q("[data-user-message-bubble]").evaluate("""el=>el.setAttribute('data-chatgpt-selection-conversation-id','different-chat')""")
                q("[data-wb=toggle]").click();q("[data-tab-wb=chat]").click()
                expect(q("[data-wb=coverage]")).to_contain_text("当前消息区尚未匹配")
                expect(anchors.locator("button")).to_have_count(0)
                expect(q("[data-wb=diagnostics]")).to_be_visible()
                q("[data-wb=diagnostics] summary").click()
                expect(q("[data-wb=markers]")).to_contain_text("ChatGPT 回合 2")
                # A visible transcript on the native /c/<id> route can be navigated
                # before a writable composer is mounted. No model access is needed.
                chat.evaluate("""()=>{const main=document.querySelector('main');
                    main.querySelector('.composer').remove();
                    main.querySelector('[data-user-message-bubble]').removeAttribute('data-chatgpt-selection-conversation-id');
                    history.pushState(null,'','/c/12345678-0000-4000-8000-123456789abc');}""")
                expect(q("[data-wb=panel]")).to_be_hidden()
                q("[data-wb=toggle]").click();q("[data-tab-wb=chat]").click()
                check_counts(3,3)
                expect(q("[data-action=history]")).to_be_hidden()
                # Native turn list still visible while the composer, route and session
                # binding have all gone. Verify the read-only map and a real scroll.
                chat.evaluate("""()=>{history.replaceState(null,'','/desktop');
                    window.scrollTo(0,0);document.querySelector('main').append(document.createElement('div'));}""")
                expect(q("[data-wb=panel]")).to_be_hidden()
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=chat]").click()
                check_counts(3,3)
                expect(ticks).to_have_count(3)
                ticks.last.focus()
                card_mark.click()
                q("[data-map-view=bookmarks]").click()
                expect(q("[data-wb=coverage]")).to_have_text("本页临时书签")
                expect(anchors.locator(".pe-wb-anchor")).to_have_count(1)
                q("[data-map-view=messages]").click()
                anchors.get_by_role("button",name="对话回合 图文练习卡").click()
                expect(q("[data-chatgpt-conversation-turn-id=card-only]")).to_be_in_viewport()

                # Exercise the conditional Chat transcript adapter. All resources and
                # RPCs come from this fixture; no live account or network route is used.
                chat_path="/desktop-fixture"
                chat_fixture=html[html.index('<div id="host">'):].replace(
                    'document.querySelector("#native-control").onclick = () => window.pe.send++;','')
                transcript=('<!doctype html><meta charset="utf-8"><main data-chatgpt-conversation-selection-target="fixture-chat"><article data-message-author-role="user" '
                            'data-message-id="chat-msg"><p data-message-content>Chat 独立片段</p></article></main>')
                chat.route("**/desktop-fixture",lambda route: route.fulfill(content_type="text/html; charset=utf-8",body=transcript+chat_fixture))
                chat.goto(origin+chat_path)
                q("[data-message-content]").evaluate("""el=>{const r=document.createRange();r.selectNodeContents(el);
                    getSelection().removeAllRanges();getSelection().addRange(r);}""")
                q(".pe-lib-star").click()
                expect(q("[data-wb=notice]")).to_contain_text("已存入")
                q("[data-wb=toggle]").click()
                q("[data-tab-wb=chat]").click()
                chat.evaluate("""()=>{const turn=document.createElement('article');
                    turn.dataset.messageAuthorRole='assistant';turn.dataset.messageId='later';
                    turn.textContent='最后一条回答';turn.style.marginTop='1600px';
                    document.querySelector('main').append(turn);}""")
                target=q("[data-message-id=later]")
                assert target.bounding_box()["y"] > chat.viewport_size["height"]
                q("[data-wb=anchors]").get_by_role("button",name="ChatGPT 最后一条回答").click()
                expect(q("[data-wb=panel]")).to_be_hidden()
                expect(target).to_be_in_viewport()
                panel.locator("[data-query]").fill("chat 独立")
                expect(panel.locator("[data-entry]")).to_have_count(1)
                chat.evaluate("""()=>document.querySelector('main').removeAttribute('data-chatgpt-conversation-selection-target')""")
                expect(q("[data-wb=toggle]")).to_be_visible()
                expect(q("[data-wb=panel]")).to_be_hidden()

                # Real report: two Chat owner portals, two transcript targets,
                # no old-style turn rows, thirty annotations and five timelines.
                chat.evaluate("""()=>{
                    document.querySelector('main').remove();
                    for (const id of ['behind','front']) {
                      const region=document.createElement('section');
                      region.dataset.chatgptConversationSelectionTarget=id;
                      region.style.cssText='position:fixed;inset:0;overflow:auto;background:white';
                      const portal=document.createElement('div');portal.dataset.aboveComposerConversationId='chatgpt:'+id;
                      region.append(portal);
                      for(let i=0;i<15;i++){
                        const article=document.createElement('article'); article.style.minHeight='180px';
                        article.dataset.responseAnnotationConversation=id;
                        if(i<(id==='front'?3:2))article.dataset.appActionTimelineScroll='';
                        const heading=document.createElement('h4');
                        heading.dataset.conversationRole=i%2?'assistant':'user';heading.textContent=i%2?'ChatGPT':'你';
                        const body=document.createElement('p');body.textContent=id+' 消息 '+i;
                        article.append(heading,body);region.append(article);
                      }
                      document.body.append(region);
                    }
                }""")
                toggle.click();q("[data-tab-wb=chat]").click()
                check_counts(15,15)
                expect(anchors.get_by_role("button",name=re.compile("behind 消息"))).to_have_count(0)
                anchors.get_by_role("button",name="你 front 消息 14",exact=True).click()
                expect(q('[data-chatgpt-conversation-selection-target="front"] p').last).to_be_in_viewport()
                chat.evaluate("""()=>{document.querySelector('[data-chatgpt-conversation-selection-target="behind"]').style.right='50%';
                                        document.querySelector('[data-chatgpt-conversation-selection-target="front"]').style.left='50%';}""")
                toggle.click()
                q("[data-tab-wb=chat]").click()
                expect(anchors.locator("button")).to_have_count(0)
                q("[data-wb=choose-region]").click()
                q('[data-chatgpt-conversation-selection-target="behind"] p').first.click()
                expect(anchors.get_by_role("button",name="你 behind 消息 0")).to_be_visible()
                expect(anchors.get_by_role("button",name=re.compile("front 消息"))).to_have_count(0)
                ticks.first.focus()
                card_mark.click()
                q("[data-map-view=bookmarks]").click()
                expect(anchors.locator(".pe-wb-anchor")).to_have_count(1)
                expect(anchors).to_contain_text("behind 消息 0")
                stored=ctx.request.post(origin+"/rpc",data={"method":"getLocalWorkbench","params":{}}).json()["bookmarks"]
                assert any(m["source"]=="chatgpt" and m["chatId"]=="behind" and m["caption"]=="behind 消息 0" for m in stored)
                q("[data-map-view=messages]").click()

                # Keep watching an explicitly chosen pane while its map is closed.
                # Simulate native history loading on scroll, recycling newer DOM.
                region=q('[data-chatgpt-conversation-selection-target="behind"]')
                region.evaluate("""r=>{r.scrollTop=400;window.addOlder=(label)=>{
                    const row=r.querySelector('article').cloneNode(true);
                    row.querySelector('p').textContent=label;
                    r.querySelector('article').before(row);};
                    window.recentMarkup=r.querySelector('article:last-child').outerHTML;}""")
                q("[data-wb=close]").click()
                region.evaluate("""r=>{r.addEventListener('scroll',()=>{
                    window.addOlder('更早的提问');r.querySelector('article:last-child').remove();
                },{once:true});r.scrollTop=0;}""")
                expect(region.locator("p").first).to_have_text("更早的提问")
                # A location is loaded and then unmounted before reopening the map.
                chat.wait_for_timeout(350)
                region.evaluate("""r=>{r.querySelector('article').remove();
                    r.insertAdjacentHTML('beforeend',window.recentMarkup);}""")
                toggle.click()
                q("[data-tab-wb=chat]").click()
                coverage=q("[data-wb=coverage]")
                check_counts(16,15)
                ticks.first.focus()
                expect(q("[data-wb=preview-label]")).to_contain_text("待加载")
                expect(q("[data-wb=preview-question]")).to_contain_text("更早的提问")
                expect(q("[data-wb=preview-jump]")).to_be_disabled()
                region.evaluate("r=>window.addOlder('更早的提问')")
                check_counts(16,16)
                anchors.get_by_role("button",name="你 更早的提问",exact=True).click()
                expect(region.locator("p").first).to_be_in_viewport()
                toggle.click()
                q("[data-tab-wb=chat]").click()
                # A remounted region with the same conversation label gets its new anchors.
                region.evaluate("""r=>{const next=r.cloneNode(true);next.querySelector('p').textContent='重挂后新位置';r.replaceWith(next);}""")
                check_counts(17,16)
                expect(anchors.get_by_role("button",name=re.compile("重挂后新位置"))).to_have_count(1)
                region.evaluate("""r=>{r.setAttribute('data-chatgpt-conversation-selection-target','another-chat');
                    r.querySelector('[data-above-composer-conversation-id]').setAttribute('data-above-composer-conversation-id','chatgpt:another-chat');
                    r.querySelectorAll('article').forEach((a,i)=>{if(i)a.remove();else a.querySelector('p').textContent='另一会话';});}""")
                q("[data-wb=choose-region]").click()
                q('[data-chatgpt-conversation-selection-target="another-chat"] p').click()
                check_counts(1,1)
                expect(anchors.get_by_role("button",name=re.compile("更早的提问"))).to_have_count(0)
                new_region=q('[data-chatgpt-conversation-selection-target="another-chat"]')
                new_region.locator("p").evaluate("p=>p.append('的后续内容')")
                expect(anchors.get_by_role("button",name=re.compile("另一会话的后续内容"))).to_have_count(1)
                check_counts(1,1)
                # Same opening text is allowed in two genuinely different messages.
                new_region.evaluate("""r=>{const original=r.querySelector('article');for(const id of ['a','b']){
                    const next=original.cloneNode(true);next.dataset.messageId=id;
                    next.querySelector('p').textContent='同一句';r.append(next);}}""")
                check_counts(3,3)
                expect(anchors.get_by_role("button",name="你 同一句",exact=True)).to_have_count(2)
                # Native panels can place rows differently from DOM insertion order.
                # Test both adapters in an offset inner scroller with a sticky title.
                for mode in ("chat","codex"):
                    chat.goto(origin+"/fixture")
                    if mode=="codex":
                        chat.evaluate("""markup=>{const wrapper=document.createElement('main');wrapper.innerHTML=markup;
                            document.querySelector('main').replaceWith(wrapper)}""",codex)
                    chat.evaluate("""mode=>{
                        const chatMode=mode==='chat';
                        const reg=document.querySelector(chatMode?'[data-chatgpt-conversation-selection-target]':'[data-app-action-timeline-scroll]');
                        const template=reg.querySelector(chatMode?'[data-chatgpt-conversation-turn-id]':'[data-virtualized-turn]');
                        const id='geometry-'+mode,portal=document.querySelector('[data-above-composer-portal]');
                        portal.dataset.aboveComposerConversationId=chatMode?'chatgpt:'+id:id;
                        if(chatMode)reg.dataset.chatgptConversationSelectionTarget=id;
                        else reg.dataset.responseAnnotationConversation=id;
                        reg.style.cssText='position:fixed;top:96px;left:64px;width:440px;height:312px;display:flex;flex-direction:column;overflow:auto;overflow-anchor:none';
                        const h=document.createElement('header');h.textContent='当前对话';h.id='pinned-title';
                        h.style.cssText='position:sticky;top:0;height:36px;flex:none;order:-1;background:white;z-index:2';reg.prepend(h);
                        for(const [i,order] of [[1,3],[2,1],[3,2]]){
                            const group=template.cloneNode(true);group.style.cssText='flex:none;order:'+order;group.id='visual-'+i;
                            const user=group.querySelector('[data-user-message-bubble]'), ai=group.querySelector('[data-local-conversation-final-assistant]');
                            if(chatMode){group.dataset.chatgptConversationTurnId='visual-'+i;user.parentElement.dataset.messageId='u'+i;ai.parentElement.dataset.messageId='a'+i;}
                            else{user.parentElement.dataset.historyMessageId='u'+i;ai.parentElement.dataset.turnKey='a'+i;}
                            user.textContent='问题 '+i;ai.textContent='长回答 '+i;
                            user.style.height='70px';ai.style.height='560px';reg.append(group);
                        }
                        template.remove();
                    }""",mode)
                    toggle.click();q("[data-tab-wb=chat]").click()
                    view="messages" if mode=="chat" else "questions"
                    q(f"[data-map-view={view}]").click()
                    def labels(numbers):
                        return [label for i in numbers for label in ([f"问题 {i}",f"长回答 {i}"] if mode=="chat" else [f"问题 {i}"])]
                    check_tick_order(labels([2,3,1]))
                    q("#visual-1").evaluate("g=>g.style.order='0'")
                    check_tick_order(labels([1,2,3]))
                    target=anchors.get_by_role("button",name=re.compile(("长回答 2" if mode=="chat" else "问题 2")+"$"))
                    target.click()
                    expect(q("[data-wb=panel]")).to_be_hidden()
                    offset=chat.evaluate("""selector=>document.querySelector('#visual-2 '+selector).getBoundingClientRect().top
                        -document.querySelector('#pinned-title').getBoundingClientRect().bottom""","[data-local-conversation-final-assistant]" if mode=="chat" else "[data-user-message-bubble]")
                    assert abs(offset-16)<=2, (mode,offset)
                    toggle.click()
                    q("[data-tab-wb=chat]").click()
                    expect(target).to_have_attribute("aria-current","location")
                # Real report shape: two Chat transcript panes, zero native turn
                # rows. The scroll position increases while *older* pages load.
                chat.goto(origin+"/fixture")
                chat.evaluate("""()=>{
                    const main=document.querySelector('main');main.replaceChildren();
                    for(const pane of ['back','tail']){
                      const r=document.createElement('section');
                      r.dataset.chatgptConversationSelectionTarget=pane;
                      r.style.cssText='position:fixed;left:24px;top:44px;width:420px;height:300px;overflow:auto;overflow-anchor:none;background:white';
                      main.append(r);
                    }
                    window.pageOfChat=({numbers,above,below,position})=>{
                      const r=main.lastElementChild, spacer=h=>{const d=document.createElement('div');d.style.height=h+'px';return d};
                      r.replaceChildren(spacer(above));
                      for(const i of numbers)for(const role of ['user','assistant']){
                        const a=document.createElement('article');a.dataset.messageId=role+i;a.style.height='68px';
                        const h=document.createElement('h4');h.dataset.conversationRole=role;h.textContent=role;h.style.margin='0';
                        const p=document.createElement('p');p.textContent=(role==='user'?'提问':'回答')+i;p.style.margin='0';
                        a.append(h,p);r.append(a);
                      }
                      r.append(spacer(below));r.scrollTop=position==='end'?r.scrollHeight:position;
                    };
                    pageOfChat({numbers:[9,10],above:900,below:0,position:'end'});
                }""")
                toggle.click();q("[data-tab-wb=chat]").click()
                expect(q("[data-map-view=questions]")).to_be_hidden()
                def chronological(numbers):
                    return [label for i in numbers for label in (f"提问{i}",f"回答{i}")]
                check_tick_order(chronological([9,10]))
                chat.evaluate("pageOfChat({numbers:[7,8],above:1100,below:900,position:1100})")
                check_tick_order(chronological([7,8,9,10]))
                chat.evaluate("pageOfChat({numbers:[5,6],above:750,below:1700,position:750})")
                check_tick_order(chronological([5,6,7,8,9,10]))
                chat.evaluate("pageOfChat({numbers:[9,10],above:1400,below:0,position:'end'})")
                expect(anchors.locator(".pe-wb-anchor").last).not_to_have_attribute("data-unloaded","")
                check_tick_order(chronological([5,6,7,8,9,10]))
                chat.evaluate("pageOfChat({numbers:[10,11],above:1580,below:0,position:'end'})")
                check_tick_order(chronological([5,6,7,8,9,10,11]))
                # Chat messages use the same numbered rail / adjacent card as
                # Codex, while keeping their own message order and source.
                ticks.last.focus()
                expect(q("[data-wb=preview-label]")).to_have_text("消息 14 · 助手回复")
                expect(q("[data-wb=preview-question]")).to_have_text("提问11")
                expect(q("[data-wb=preview-answer]")).to_have_text("回答11")
                chat.keyboard.press("ArrowUp")
                expect(ticks.nth(12)).to_be_focused()
                expect(q("[data-wb=preview-label]")).to_have_text("消息 13 · 你的提问")
                expect(q("[data-wb=coverage] strong")).to_have_text("14 条消息")
                for width in (1060,375):
                    chat.set_viewport_size({"width":width,"height":760})
                    rail_box=q("[data-wb=anchors]").bounding_box()
                    card_box=q("[data-wb=preview-card]").bounding_box()
                    assert rail_box["x"]+rail_box["width"]<card_box["x"]
                    assert abs(rail_box["y"]-card_box["y"])<2 and card_box["x"]+card_box["width"]<=width
                q("[data-wb=preview-jump]").click()
                expect(q("[data-wb=panel]")).to_be_hidden()
                expect(q('[data-message-id="user11"] p')).to_be_in_viewport()
                # Catalog uses the current form without requiring a model; changes in
                # placement reach the existing widget without reloading the chat.
                library.reload();library.locator("[data-open-model]").click()
                dialog=library.locator("[data-model-dialog]")
                popup=dialog.locator("[data-success-popup]")
                expect(popup).not_to_be_checked()
                popup.check()
                dialog.locator("[name=model]").fill("")
                dialog.locator("[data-list-models]").click()
                expect(dialog.locator("datalist option")).to_have_count(2)
                expect(dialog.locator("[name=model]")).to_have_value("")
                dialog.locator("[data-model-choices]").select_option("fixture-alt")
                expect(dialog.locator("[name=model]")).to_have_value("fixture-alt")
                chat.set_viewport_size({"width":1060,"height":760})
                chat.goto(origin+"/fixture")
                dialog.locator("[data-placement]").select_option("floating")
                expect(q("[data-pe-submit-space]")).to_have_count(0)
                choices=dialog.locator("[data-rail-choices]")
                expect(choices).to_be_visible()
                rail=q(".pe-widget .pe-rail-frame")
                primary=rail.locator("[data-action=enhance]")
                tools_button=rail.locator("[data-wb=toggle]")
                expect(rail).to_have_attribute("data-shape","corner")
                for style in ("vertical","corner"):
                    choices.locator('[value="'+style+'"]').check()
                    expect(rail).to_have_attribute("data-shape",style)
                    expect(q("[data-wb=toggle]")).to_have_count(1)
                    tools_button.click()
                    q("[data-tab-wb=chat]").click()
                    q("[data-wb=pin]").click()
                    expect(primary).to_have_accessible_name("小地图")
                    q("[data-wb=close]").click()
                    primary.click()
                    expect(q("[data-pane-wb=chat]")).to_be_visible()
                    q("[data-wb=back]").click()
                    expect(q("[data-wb=run]")).to_be_visible()
                    q("[data-tab-wb=chat]").click();q("[data-wb=pin]").click()
                    expect(primary).to_have_accessible_name("Prompt 增强")
                    tools_button.click()
                    for width in (1000,375):
                        chat.set_viewport_size({"width":width,"height":760})
                        a,b=primary.bounding_box(),tools_button.bounding_box()
                        assert a and b and a["x"]>width-100 and b["x"]+b["width"]<=width+1
                        if style=="corner":
                            assert a["width"]==48 and b["width"]==26 and b["x"]>a["x"]+20
                        else:
                            assert a["y"]+a["height"]<=b["y"]+1 and b["width"]>=28,(style,a,b)
                        tools_button.click()
                        expect(q("[data-wb=panel]")).to_be_visible()
                        for tab in ["library","chat"]:
                            if not q('[data-tab-wb="'+tab+'"]').is_visible(): q("[data-wb=back]").click()
                            q('[data-tab-wb="'+tab+'"]').click()
                            expect(q('[data-pane-wb="'+tab+'"]')).to_be_visible()
                        tools_button.click()
                        expect(q("[data-wb=panel]")).to_be_hidden()
                    chat.set_viewport_size({"width":1060,"height":760})
                    editor=q(".editor")
                    editor.fill("请整理会议记录")
                    primary.click()
                    expect(editor).to_have_text("合成改写完成")
                    q("[data-action=undo]").click()
                    expect(editor).to_have_text("请整理会议记录")
                    tools_button.click()
                    q("[data-tab-wb=settings]").click()
                    q("[data-rail-options] [data-action=templates]").click()
                    expect(q("[data-template-list]")).to_be_visible()
                    chat.keyboard.press("Escape")
                    expect(q("[data-action=templates]")).to_be_focused()
                    q("[data-wb=close]").click()
                    library.reload()
                    library.locator("[data-open-model]").click()
                    expect(choices.locator('[value="'+style+'"]')).to_be_checked()
                    chat.reload()
                    expect(rail).to_have_attribute("data-shape",style)
                choices.locator('[value="vertical"]').check()
                dialog.locator("[data-placement]").select_option("inline")
                expect(choices).to_be_hidden()
                expect(q("[data-pe-submit-space]")).to_have_count(1)
                expect(q(".pe-workbench > [data-wb=toggle]")).to_have_count(1)
                expect(q(".pe-toolbar button:visible")).to_have_count(1)
                expect(q(".pe-toolbar .pe-trigger-label")).to_be_hidden()
                expect(q(".pe-toolbar [data-action=enhance] svg")).to_be_visible()
                expect(q("[data-rail-options] [data-action=context]")).to_have_count(1)
                dialog.locator("[data-placement]").select_option("floating")
                expect(rail).to_have_attribute("data-shape","vertical")
                dialog.locator("[data-placement]").select_option("inline")
                expect(q("[data-pe-submit-space]")).to_have_count(1)
                assert q("[data-pe-submit-space]").evaluate("el=>el.nextElementSibling.contains(document.querySelector('#native-control'))")
                dialog.locator("[data-close-model]").click()

                # Existing local Codex thread, navigating from a different conversation.
                tid="12345678-1111-4444-8888-123456789abc"
                created=ctx.request.post(origin+"/rpc",data={"method":"savePromptEntries","params":{"scope":"本机个人库",
                    "operationId":"cross-fixture","items":[{"itemKey":"one","title":"跨会话定位","body":"重复",
                    "origin":{"kind":"chat","source":"codex","chatId":tid,"messageId":"user:h1","role":"user","offset":5,"before":"后","after":"结束"}}]}})
                assert created.json()["ok"]
                chat.evaluate("""([markup,expected])=>{window.testOpenThread=async target=>{
                    if(target!==expected)throw Error('wrong-target');
                    const holder=document.createElement('main');holder.innerHTML=markup;
                    holder.querySelector('[data-response-annotation-conversation]').dataset.responseAnnotationConversation=target;
                    holder.querySelector('[data-above-composer-portal]').dataset.aboveComposerConversationId=target;
                    holder.querySelector('[data-user-message-bubble]').textContent='前重复；后重复结束';
                    document.querySelector('main').replaceWith(holder);
                }}""",[codex,tid])
                toggle.click();q("[data-tab-wb=library]").click()
                quick=q("[data-pane-wb=library]");quick.locator("[data-query]").fill("跨会话定位")
                quick.locator("[data-entry]").click()
                expect(quick.locator("[data-name]")).to_have_text("跨会话定位")
                quick.locator("[data-reveal]").click()
                chat.wait_for_function("""()=>{const r=CSS.highlights.get('cx-personal-prompt-source')?.values().next().value;
                    return r?.toString()==='重复' && r.startOffset===5}""")
                outcome=chat.evaluate("""async()=>{
                    const {sourceRange}=await import('/shared/source-navigation.mjs');
                    const node=document.querySelector('[data-user-message-bubble]');
                    return [sourceRange(node,'重复')===null,sourceRange(node,'重复',{before:'后',after:'结束'})?.startOffset];
                }""")
                assert outcome==[True,5]
                # Exercise ChatGPT's conditional path using an existing host-owned
                # sidebar link. The origin has already been saved by another window.
                chat.goto(origin+"/fixture")
                cid="12345678-2222-4444-8888-123456789abc"
                created=ctx.request.post(origin+"/rpc",data={"method":"savePromptEntries","params":{"scope":"本机个人库",
                    "operationId":"chat-link-fixture","items":[{"itemKey":"one","title":"聊天跨页定位","body":"会话甲合成用户",
                    "origin":{"kind":"chat","source":"chatgpt","chatId":cid,"messageId":"user:h1","role":"user"}}]}})
                assert created.json()["ok"]
                chat.evaluate("""id=>{const a=document.createElement('a');a.href='/c/'+id;a.textContent='来源聊天';
                    a.onclick=e=>{e.preventDefault();document.querySelector('[data-chatgpt-conversation-selection-target]').dataset.chatgptConversationSelectionTarget=id;
                      document.querySelector('[data-above-composer-portal]').dataset.aboveComposerConversationId='chatgpt:'+id;};
                    document.querySelector('aside').append(a);}""",cid)
                toggle.click();q("[data-tab-wb=library]").click();quick=q("[data-pane-wb=library]")
                quick.locator("[data-query]").fill("聊天跨页定位")
                quick.locator("[data-entry]").click()
                expect(quick.locator("[data-name]")).to_have_text("聊天跨页定位")
                quick.locator("[data-reveal]").click()
                chat.wait_for_function("()=>CSS.highlights.get('cx-personal-prompt-source')?.values().next().value?.toString()==='会话甲合成用户'")
                assert not errors,errors
                browser.close()
            print("Passed library and desktop fixtures (session management removed): manual, text range, cross-message review, search, insert, stale draft, undo, batch pick, tokens, bookmark and offline Chat transcript collection.")
        finally:
            provider.close()
            server.shutdown();server.server_close()
            process.stdin.close();process.wait(timeout=8)

if __name__=="__main__":
    main()
