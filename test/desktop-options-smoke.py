"""Exercise the remembered desktop controls and render the actual widget with synthetic data."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
from threading import Thread
from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
fixture=runpy.run_path(str(ROOT/"test/composer-smoke.py"))

def open_options(page):
    page.locator("[data-wb=toggle]").click()
    page.locator("[data-tab-wb=settings]").click()
    return page.locator(".pe-desktop-options")

def chat_identity(page,name):
    page.evaluate("""name=>{
      document.querySelector('[data-above-composer-portal]').dataset.aboveComposerConversationId=name;
      document.querySelector('[data-response-annotation-conversation]').dataset.responseAnnotationConversation=name;
      document.querySelector('[data-user-message-bubble]').textContent=name+' 的问题';
      document.querySelector('[data-local-conversation-final-assistant]').textContent=name+' 的答复'
    }""",name)

def run(base_url,shots):
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="msedge",headless=True)
        ctx=browser.new_context(viewport={"width":1000,"height":740},device_scale_factor=1.5)
        a,b=ctx.new_page(),ctx.new_page()
        errors=[]
        for page,session in [(a,"会话甲"),(b,"会话乙")]:
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.goto(base_url);chat_identity(page,session)
        opt=open_options(a)
        toggle=opt.locator("[data-action=context]")
        choice=opt.locator("[data-action=templates]")
        expect(toggle).not_to_be_checked()
        expect(opt.locator("[data-selected-template]")).to_have_text("跟随默认")
        choice.click();opt.locator('[data-catalog] input[value="structured"]').check()
        toggle.check()
        expect(choice).to_be_enabled()
        expect(opt.locator("[data-selected-template]")).to_have_text("结构化表达")
        if shots:
            a.mouse.move(5,5);toggle.evaluate("e=>e.blur()")
            a.locator("[data-wb=panel]").screenshot(path=str(shots/"options-closed.png"))
        choice.click();expect(opt.locator("[data-catalog] input:visible")).to_have_count(7)
        if shots:
            choice.evaluate("e=>e.blur()")
            a.locator("[data-wb=panel]").screenshot(path=str(shots/"options-expanded.png"))
            a.set_viewport_size({"width":375,"height":630})
            a.evaluate("""()=>{const s=document.documentElement.style;for(const [k,v] of Object.entries({
              'text':'#e8eae9','text-muted':'#aaaead','bg':'#292c2b','surface':'#1b1e1d','border':'#3d413f','accent':'#92b9ff'
            }))s.setProperty('--cx-page-'+k,v)}""")
            a.locator("[data-wb=panel]").screenshot(path=str(shots/"options-dark-narrow.png"))
        assert opt.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        assert not a.locator('.pe-widget [data-menu=templates],.pe-widget [data-menu=history]').count()
        a.locator("[data-wb=close]").click()
        for page,session in ((a,"会话甲"),(b,"会话乙")):
            page.bring_to_front()
            for turn in (1,2):
                page.locator(".editor").fill(session+str(turn))
                page.locator("[data-action=enhance]").click()
                expect(page.locator(".editor")).to_have_text("合成改写｜"+session+str(turn))
                req=page.evaluate("pe.calls.at(-1)")
                assert req["template"]=={"kind":"saved","id":"structured"}
                assert [m["text"] for m in req["evidence"]]==[session+" 的问题",session+" 的答复"]
        b.reload();chat_identity(b,"会话丙");opt=open_options(b)
        expect(opt.locator("[data-selected-template]")).to_have_text("结构化表达")
        expect(opt.locator("[data-action=context]")).to_be_checked()
        opt.locator("[data-action=context]").uncheck()
        opt.locator("[data-action=templates]").click()
        opt.locator('[data-catalog] input[value=""]').check()
        b.locator("[data-wb=close]").click()
        a.reload();chat_identity(a,"会话甲")
        a.locator(".editor").fill("使用跟随默认");a.locator("[data-action=enhance]").click()
        expect(a.locator(".editor")).to_have_text("合成改写｜使用跟随默认")
        req=a.evaluate("pe.calls.at(-1)");assert req["template"]=={"kind":"default"} and "evidence" not in req
        # An old saved template can disappear from the workspace catalog.
        a.evaluate("""()=>localStorage.setItem('settings',JSON.stringify({lastEnhanceTemplateId:'removed-template',
            useRecentChatHistory:true,previewHistory:true,composerPlacement:'inline'}))""")
        a.reload();chat_identity(a,"核对聊天");opt=open_options(a)
        expect(opt.locator("[data-selected-template]")).to_have_text("跟随默认")
        expect(opt.locator("[data-action=context]")).to_be_checked()
        a.locator("[data-wb=close]").click()
        a.locator(".editor").fill("先核对两条历史")
        a.locator("[data-action=enhance]").click()
        confirm=opt.locator("[data-confirm-history]")
        expect(confirm).to_be_visible()
        assert a.evaluate("pe.calls.length")==0
        opt.locator(".pe-history-row input").first.uncheck()
        confirm.click()
        expect(a.locator(".editor")).to_have_text("合成改写｜先核对两条历史")
        assert a.evaluate("pe.calls.at(-1).evidence")==[{"role":"assistant","text":"核对聊天 的答复"}]
        saved=a.evaluate("JSON.parse(localStorage.getItem('settings'))")
        assert not saved.get("lastEnhanceTemplateId") and saved["useRecentChatHistory"] and saved["composerPlacement"]=="inline"
        assert not errors, errors
        browser.close()
    print("Desktop options: two windows, repeated runs, reload, current-chat evidence and default reset passed.")

if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--shots",type=Path);args=parser.parse_args()
    html=fixture["HTML"].replace("preview: true","preview: false")
    html=html.replace('{id:"light",name:"轻改",acceptsHistory:true},','''{id:"light",name:"轻改",acceptsHistory:true},
    {id:"structured",name:"结构化表达",acceptsHistory:true},{id:"daily",name:"日常沟通",acceptsHistory:true},
    {id:"dev",name:"开发任务",acceptsHistory:true},{id:"concise",name:"精简",acceptsHistory:true},''')
    html=html.replace('name:"无历史"','name:"旧版增强模板"')
    html=html.replace('{ get: async () => ({previewHistory:window.pe.preview}), onChange: () => () => {} }',"""
    {get:async()=>JSON.parse(localStorage.getItem('settings')||'{}'),
     set:async v=>{localStorage.setItem('settings',JSON.stringify(v));dispatchEvent(new Event('preferences'))},
     onChange:fn=>{const cb=()=>fn(JSON.parse(localStorage.getItem('settings')||'{}'));addEventListener('storage',cb);addEventListener('preferences',cb);
       return ()=>{removeEventListener('storage',cb);removeEventListener('preferences',cb)}}}""")
    fixture["Handler"].do_GET.__globals__["HTML"]=html
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(fixture["Handler"],directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:run(f"http://127.0.0.1:{server.server_port}/fixture",args.shots)
    finally:server.shutdown();server.server_close()
