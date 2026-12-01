"""Exercise the real desktop prompt picker with a single result and with a long draft."""
from playwright.sync_api import expect


def check_picker(chat,ctx,origin):
    q=chat.locator
    pane=q("[data-pane-wb=library]")
    toggle=q("[data-wb=toggle]")
    pin=q("[data-wb=pin]")
    back=q("[data-wb=back]")
    def rpc(name,params):
        reply=ctx.request.post(origin+"/rpc",data={"method":name,"params":params}).json()
        assert reply["ok"],reply.get("error")
        return reply
    chat.set_viewport_size({"width":375,"height":640})
    toggle.click()
    expect(q("[data-pane-wb=home]")).to_be_visible()
    q("[data-tab-wb=library]").click()
    expect(pane.locator("[data-entry]")).to_have_count(1)
    expect(pane.locator("[data-preview]")).to_be_hidden()
    expect(pane.locator("[data-row-copy]")).to_be_visible()
    expect(pane.locator("[data-row-insert]")).to_be_visible()
    pane.locator("[data-add]").click()
    expect(pane.locator("[data-capture]")).to_be_visible()
    pane.locator("[data-new]").click()
    expect(pane.locator("[data-form]")).to_be_visible()
    back.click()
    pin.click();expect(pin).to_have_attribute("aria-pressed","true")
    q(".editor").click()
    expect(panel:=q("[data-wb=panel]")).to_be_visible()
    q("[data-wb=close]").click();chat.reload();toggle.click()
    expect(pane).to_be_visible();expect(pin).to_have_attribute("aria-pressed","true")
    pin.click();expect(pin).to_have_attribute("aria-pressed","false")
    scope=rpc("searchPromptEntries",{})["scope"]
    body=("检查本周记录中的事实、证据及待确认的决定。\n"*150).strip()
    result=rpc("savePromptEntries",{"scope":scope,"operationId":"long-reader-case","items":[{"itemKey":"1","title":"会议行动项",
        "body":body,"origin":{"kind":"chat","source":"chatgpt","chatId":"fixture-a","messageId":"user:h1","role":"user"}}]})
    try:
        ctx.grant_permissions(["clipboard-read","clipboard-write"],origin=origin)
        pane.locator("[data-query]").fill("会议行动项")
        expect(pane.locator("[data-entry]")).to_have_text(__import__("re").compile("会议行动项"))
        expect(pane.locator("[data-preview]")).to_be_hidden()
        pane.locator("[data-row-copy]").click();expect(pane.locator("[data-status]")).to_contain_text("已复制正文")
        assert chat.evaluate("navigator.clipboard.readText()").replace("\r\n","\n")==body
        pane.locator("[data-entry]").click()
        expect(pane.locator("[data-name]")).to_have_text("会议行动项")
        expect(pane.locator("[data-list]")).to_be_hidden();expect(pane.locator("[data-quote]")).to_be_hidden()
        reader=pane.locator(".pe-picker-reading")
        controls=[q(".pe-tool-head"),pane.locator("[data-copy]"),pane.locator("[data-insert]")]
        before=[loc.bounding_box() for loc in controls]
        assert reader.evaluate("el=>{el.scrollTop=el.scrollHeight;return el.scrollTop}")>1000
        assert before==[loc.bounding_box() for loc in controls]
        assert panel.evaluate("el=>el.scrollHeight<=el.clientHeight+1")
        expect(controls[-1]).to_be_in_viewport();expect(pane.locator("[data-reveal]")).to_be_in_viewport()
        controls[1].click();expect(pane.locator("[data-status]")).to_contain_text("已复制正文")
        pane.locator("[data-source] summary").click()
        expect(pane.locator("[data-quote]")).to_have_text(body)
        back.click()
        expect(pane.locator("[data-query]")).to_have_value("会议行动项")
        expect(pane.locator("[data-entry]")).to_be_focused()
    finally:
        rpc("deletePromptEntry",{"scope":scope,"id":result["ids"][0],"expectedRevision":0})
    pane.locator("[data-query]").fill("")
    q("[data-wb=close]").click()
    chat.set_viewport_size({"width":1060,"height":760})
