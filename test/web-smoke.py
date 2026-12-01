"""Drive the actual CodexHost Web plugin center, page and unsent composer."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from threading import Event, Thread
from time import monotonic, sleep
from urllib.parse import urlsplit
from zipfile import ZipFile
from playwright.sync_api import expect, sync_playwright


class Provider:
    def __init__(self):
        self.calls = []
        self.block_at = set()
        self.release = Event()
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path != "/v1/models":
                    self.send_error(404);return
                data=json.dumps({"data":[{"id":"fixture-model"},{"id":"fixture-alt"}]}).encode()
                self.send_response(200);self.send_header("Content-Type","application/json")
                self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)

            def do_POST(self):
                # This process receives only the test model key and synthetic text.
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                provider.calls.append((self.path, self.headers.get("Authorization"), body))
                if len(provider.calls) in provider.block_at:
                    provider.release.wait(15)
                content = body["messages"][-1]["content"]
                text = "OK" if content == "Reply with just the word OK." else "合成改写完成"
                if "⟦CH_REF_1⟧" in content:
                    text = "保留网址 ⟦CH_REF_1⟧，这是一份合成草稿。"
                payload = json.dumps({"choices": [{"message": {"content": text}, "finish_reason": "stop"}]}).encode()
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                except OSError:
                    pass

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.endpoint = f"http://127.0.0.1:{self.server.server_port}/v1"
        Thread(target=self.server.serve_forever, daemon=True).start()

    def wait(self, count, seconds=12):
        deadline = monotonic() + seconds
        while len(self.calls) < count and monotonic() < deadline:
            sleep(0.05)
        assert len(self.calls) >= count, count

    def close(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()


def browse_plugins(page):
    page.get_by_role("button", name="插件", exact=True).click(timeout=8000)
    page.get_by_text("插件中心", exact=True).first.click(timeout=8000)


def import_zip(page, archive):
    page.locator('[data-action="open-import"]').click()
    dialog = page.get_by_role("dialog", name="导入插件", exact=True)
    dialog.locator('input[type="file"]').set_input_files(str(archive.resolve()))
    dialog.get_by_role("button", name="安装", exact=True).click()
    try:
        expect(dialog).to_be_hidden(timeout=8000)
    except AssertionError as error:
        raise AssertionError(dialog.inner_text()) from error


def update_zip(page, host_dir, archive):
    extension = "codexhost-prompt-enhancer"
    metadata = host_dir / "host-extensions" / extension / "active.json"
    active = json.loads(metadata.read_text(encoding="utf-8"))
    address = urlsplit(page.url)
    origin = f"{address.scheme}://{address.netloc}"
    assert address.hostname == "127.0.0.1"
    result = page.request.post(f"{origin}/api/extensions/upload", data=archive.read_bytes(),
        headers={"Content-Type": "application/zip", "Origin": origin},
        params={"id": extension, "expectedDigest": active["digest"], "expectedActivationId": active["activationId"]})
    assert result.ok, f"Host ZIP update returned HTTP {result.status}"
    page.reload(wait_until="domcontentloaded")
    browse_plugins(page)


def check_large_workspace(page, args, plugin_name):
    data_root = args.host_dir.resolve()
    folder = (data_root / "host-extension-data" / "codexhost-prompt-enhancer").resolve()
    assert data_root in folder.parents and (folder / "model-profile.json").exists()
    space = {
        "schemaVersion": 1, "revision": 4, "defaultTemplateId": "legacy" if args.legacy else "light",
        "templateOverrides": {}, "customTemplates": [],
        "samples": [{"id": f"extent-{i}", "title": f"合成容量样例 {i}", "draft": "字" * 5500} for i in range(31)],
    }
    if args.legacy:
        space["customTemplates"].append({"id": "legacy", "name": "旧版增强模板", "system": "旧版合成系统指令", "user": "{{history}}{{draft}}"})
    payload = json.dumps(space, ensure_ascii=False, separators=(",", ":")).encode()
    assert 500 * 1024 < len(payload) <= 512 * 1024
    (folder / "workspace.json").write_bytes(payload)
    browse_plugins(page)
    if "个人版" in plugin_name:
        page.get_by_text(re.compile(r"^已安装\s*\(")).click()
    panel = open_settings(page, plugin_name)
    panel.locator("[data-sample]").select_option("extent-30", timeout=9000)
    assert len(panel.locator("[data-draft]").input_value()) == 5500
    print(f"Web Host getWorkspace: loaded and selected a sample from {len(payload)} byte workspace")


def details(page, name):
    # Filter to the marketplace card to avoid the tab with the same title.
    page.get_by_role("button", name=re.compile(re.escape(name))).filter(has_text="dachui" if name=="Prompt++" else "Danny").click(timeout=8000)
    return page.get_by_role("dialog").filter(has=page.get_by_role("switch", name=name, exact=True))


def open_settings(page, name, require_enabled=False):
    dialog = details(page, name)
    toggle = dialog.get_by_role("switch", name=name, exact=True)
    if require_enabled:
        expect(toggle).to_have_attribute("aria-checked", "true")
    if toggle.get_attribute("aria-checked") == "false":
        toggle.click()
    dialog.get_by_role("button", name="打开页面", exact=True).click(timeout=8000)
    panel = page.locator(".pe-page")
    expect(panel).to_be_visible(timeout=8000)
    return panel


def workflow(page, args, provider):
    browse_plugins(page)
    if args.legacy:
        if not args.legacy_installed:
            import_zip(page, args.legacy)
        settings = open_settings(page, "提示词增强")
        expect(settings.locator('input[name="baseUrl"]')).to_be_enabled(timeout=8000)
        for field, value in {
            "baseUrl": provider.endpoint, "model": "synthetic-web-model",
            "apiKey": "synthetic-web-key", "prompt": "旧版合成系统指令",
        }.items():
            settings.locator(f'[name="{field}"]').fill(value)
        settings.locator("button[type=submit]").click()
        expect(settings.get_by_role("status")).to_contain_text("设置已保存")
        browse_plugins(page)
        dialog = details(page, "提示词增强")
        preference = dialog.get_by_role("switch", name="展示历史消息预览")
        if preference.get_attribute("aria-checked") != "true":
            preference.click()
        expect(preference).to_have_attribute("aria-checked", "true")
        dialog.get_by_role("button", name="关闭", exact=True).click()
    with ZipFile(args.zip) as package:
        manifest = json.loads(package.read("manifest.json"))
    plugin_name = manifest["name"]["zh-CN"]
    card = page.get_by_role("button", name=re.compile(re.escape(plugin_name))).filter(has_text=manifest["author"])
    if args.legacy:
        update_zip(page, args.host_dir, args.zip)
    elif not args.installed:
        import_zip(page, args.zip)
    if "个人版" in plugin_name:
        page.get_by_text(re.compile(r"^已安装\s*\(")).click()
    version = manifest["version"]
    expect(card).to_contain_text(f"v{version}")
    panel = open_settings(page, plugin_name, require_enabled=bool(args.legacy))
    q = panel.locator
    q("[data-open-model]").click()
    expect(q('input[name="baseUrl"]')).to_be_enabled(timeout=8000)
    if args.legacy:
        expect(q('input[name="baseUrl"]')).to_have_value(provider.endpoint)
        expect(q('input[name="model"]')).to_have_value("synthetic-web-model")
        expect(q("[data-system]")).to_have_value("旧版合成系统指令")
        assert q("[data-edit-template]").input_value() == "legacy"
    else:
        q('input[name="baseUrl"]').fill(provider.endpoint)
        q('input[name="model"]').fill("synthetic-web-model")
        q('input[name="apiKey"]').fill("synthetic-web-key")
    q("[data-test-model]").click()
    expect(q("[data-model-status]")).to_contain_text("连接测试通过", timeout=10000)
    assert provider.calls[0][0:2] == ("/v1/chat/completions", "Bearer synthetic-web-key")
    assert provider.calls[0][2]["messages"] == [{"role": "user", "content": "Reply with just the word OK."}]
    expect(q("[data-advanced]")).to_be_hidden()
    if not args.legacy:
        q('button[type="submit"]').click()
        expect(q("[data-model-status]")).to_contain_text("设置已保存")
    q("[data-close-model]").click()

    q("[data-sample]").select_option("dev-docs")
    q("[data-trial-template]").select_option("editing")
    q("[data-edit-instruction]").click()
    q("[data-system]").fill("未保存的合成系统指令")
    q("[data-try-instruction]").click()
    q("[data-open-preview]").click()
    expect(q("[data-payload]")).to_contain_text("未保存的合成系统指令")
    expected = json.loads(q("[data-payload]").inner_text())
    assert len(provider.calls) == 1
    provider.block_at.add(2)
    q("[data-run-trial]").click()
    provider.wait(2)
    if not args.legacy:
        sleep(10.7)
        expect(q("[data-trial-status]")).to_contain_text("增强中")
    provider.release.set()
    expect(q("[data-trial-result]")).to_be_visible(timeout=10000)
    assert provider.calls[1][2] == expected
    expect(q("[data-diff]")).to_contain_text("合成改写完成")
    q("[data-compare]").click()
    expect(q("[data-answers]")).to_contain_text("增强稿回答", timeout=10000)
    assert len(provider.calls) == 4
    assert sorted(len(body["messages"]) for _, _, body in provider.calls[-2:]) == [1, 1]
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
        page.set_viewport_size({"width": 1480, "height": 1640})
        panel.evaluate("el => el.scrollIntoView({block: 'start'})")
        bounds = panel.bounding_box()
        top = max(0, bounds["y"])
        page.screenshot(path=str(args.screenshots / "web-trial.png"), clip={
            "x": bounds["x"], "y": top, "width": bounds["width"], "height": min(bounds["height"], 1640 - top),
        })
        page.set_viewport_size({"width": 1280, "height": 1000})

    q("#pe-batch-tab").click()
    q('[data-batch-templates] input[value="light"]').check()
    q('[data-batch-templates] input[value="development"]').check()
    q("[data-run-batch]").click()
    expect(q("[data-batch-status]")).to_contain_text("4 / 4", timeout=10000)
    expect(q("[data-batch-results] details")).to_have_count(4)
    assert len(provider.calls) == 8
    provider.block_at.add(10)
    provider.release.clear()
    q("[data-run-batch]").click()
    provider.wait(10)
    q("[data-stop-batch]").click()
    expect(q("[data-batch-status]")).to_contain_text("已停止", timeout=10000)
    expect(q("[data-batch-results] details")).to_have_count(4)
    expect(q("[data-batch-results] details").first).to_contain_text("已完成")
    provider.release.set()
    sleep(0.7)
    assert len(provider.calls) == 10
    print("Web plugin page: test auth, preview equality, trial, 2 answers, batch 4/4, stop after 2 requests passed")

    # Opening an unsent new draft keeps testing within this browser and independent Host.
    page.get_by_role("button", name="新建会话", exact=True).first.click(timeout=8000)
    composer = page.locator('[data-cx-region="conversation"] [data-composer-input][contenteditable="true"]:visible')
    expect(composer).to_have_count(1, timeout=8000)
    original = "这是一份带链接的合成草稿 https://example.org/fixture"
    composer.fill(original)
    widget = page.locator(".pe-widget")
    expect(widget).to_be_visible()
    assert widget.get_attribute("data-aligned") is None
    widget.locator("[data-action=templates]").click()
    widget.locator('[data-catalog] input[value="development"]').wait_for()
    widget.locator('[data-catalog] input[value="development"]').check()
    widget.locator("[data-action=enhance]").click()
    expect(composer).to_contain_text("保留网址 https://example.org/fixture", timeout=12000)
    assert "⟦CH_REF_1⟧" in provider.calls[-1][2]["messages"][-1]["content"]
    expect(widget.locator("[data-action=templates]")).not_to_have_attribute("data-active", "")
    widget.locator("[data-action=result]").click()
    expect(widget.locator("[data-before]")).to_have_value(original)
    widget.locator("[data-action=undo]").click()
    expect(composer).to_have_text(original, timeout=8000)
    composer.fill("")
    print("Web composer: temporary template, literal URL, before/after, draft write-back and undo passed")
    check_large_workspace(page, args, plugin_name)
    browse_plugins(page)
    if "个人版" in plugin_name:
        page.get_by_text(re.compile(r"^已安装\s*\(")).click()
    dialog = details(page, plugin_name)
    if args.legacy:
        expect(dialog.get_by_role("switch", name="展示历史消息预览")).to_have_attribute("aria-checked", "true")
    dialog.get_by_role("switch", name=plugin_name, exact=True).click()
    expect(dialog.get_by_role("switch", name=plugin_name, exact=True)).to_have_attribute("aria-checked", "false")
    dialog.get_by_role("button", name="关闭", exact=True).click()
    page.get_by_role("button", name="新建会话", exact=True).first.click(timeout=8000)
    expect(page.locator(".pe-widget")).to_have_count(0)
    print("Web plugin center: hot disable passed")
    if args.legacy:
        update_zip(page, args.host_dir, args.legacy)
        old_card = page.get_by_role("button", name=re.compile("提示词增强")).filter(has_text="Danny")
        expect(old_card).to_contain_text("v1.2.2")
        old_panel = open_settings(page, "提示词增强")
        expect(old_panel.locator('[name="prompt"]')).to_have_value("旧版合成系统指令")
        expect(old_panel.locator('[name="baseUrl"]')).to_have_value(provider.endpoint)
        page.get_by_role("button", name="新建会话", exact=True).first.click(timeout=8000)
        composer.fill("合成回退草稿")
        page.locator(".pe-widget [data-action=enhance]").click()
        expect(composer).to_have_text("合成改写完成", timeout=10000)
        assert provider.calls[-1][1] == "Bearer synthetic-web-key"
        assert provider.calls[-1][2]["messages"][0]["content"] == "旧版合成系统指令"
        composer.fill("")
        print("Web Host versioned ZIP update and rollback: preserved prompt, key, URL, model and history preference")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("host_dir", type=Path)
    parser.add_argument("zip", type=Path)
    parser.add_argument("--legacy", type=Path)
    parser.add_argument("--legacy-installed", action="store_true")
    parser.add_argument("--installed", action="store_true")
    parser.add_argument("--screenshots", type=Path)
    args = parser.parse_args()
    if not args.host_dir.name.startswith("prompt-enhancer-130-host-"):
        raise SystemExit("Use the dedicated synthetic Host directory")
    log = (args.host_dir / "web-out.log").read_text(encoding="utf-8")
    url = re.search(r"http://127\.0\.0\.1:\d+/\?token=[^\s]+", log)[0]
    provider = Provider()
    try:
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 1000})
            page.set_default_timeout(9000)
            announcement = page.locator("[data-codexhost-release-announcement-dialog]").get_by_role("button", name="我知道了")
            page.add_locator_handler(announcement, lambda button: button.click())
            page.goto(url, wait_until="domcontentloaded")
            workflow(page, args, provider)
            browser.close()
    finally:
        provider.close()


if __name__ == "__main__":
    main()
