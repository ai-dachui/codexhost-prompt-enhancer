"""Exercise the installed desktop widget reconciler and the original plugin in Chromium.

The pages are fixtures. They do not load ChatGPT Desktop or any account data.
Only the host registry and surface bridge are substitutes.
"""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright


HOST_BRIDGE = """
let current;
function installDesktopExtensionHost() {
  return { modules: { get: () => current.module, subscribe: () => () => {} } };
}
function createDesktopExtensionSurface({ container }) {
  const controller = new AbortController();
  return {
    async mount(place) {
      place();
      const shadow = container.attachShadow({mode: "open"});
      const css = document2Link(container.ownerDocument);
      const root = container.ownerDocument.createElement("div");
      shadow.append(css, root);
      current.mounts++;
      current.module.mount(root, {...current.api, signal: controller.signal});
    },
    async refreshSettings() {},
    syncLocale() {},
    dispose() { controller.abort(); container.remove(); current.disposals++; },
  };
}
function document2Link(doc) {
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "/shared/style.css";
  return link;
}
export function startFixture(doc, manifest, module, api) {
  const record = {id: manifest.id, settingsRevision: 0, manifest};
  current = {module, api, enabled: true, mounts: 0, disposals: 0};
  const client = {
    snapshotHostExtensions: async () => ({extensions: current.enabled ? [record] : []}),
    subscribeHostExtensionsChanged: () => () => {},
  };
  current.host = createDesktopExtensionWidgetHost({document: doc, getClient: () => client, getLocale: () => "zh-CN"});
  return current;
}
"""

HTML = """<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<style>
  :root { --cx-page-text:#222; --cx-page-surface:white; --cx-page-bg:#f5f5f5;
    --cx-page-border:#aaa; --cx-page-accent:#3564ba; --cx-page-text-muted:#555; --cx-page-radius:6px; }
  .composer { position:fixed; left:12px; right:12px; bottom:16px; border:1px solid #aaa; padding:8px; }
  .editor { padding:6px; min-height:50px; }
  .row { height:36px; display:flex; align-items:center; justify-content:space-between; }
</style>
<div id="mode"></div>
<script type="module">
import { mount } from "/widget/index.mjs";
import { startFixture } from "/probe-host.mjs";
const manifest = await (await fetch("/manifest.json")).json();
const region = document.querySelector("#mode");
let mountedOnce;
function mode(kind) {
  const wrapper = document.createElement("div");
  wrapper.className = "composer";
  const input = document.createElement("div");
  input.className = "editor";
  input.contentEditable = "true";
  input.setAttribute("role", "textbox");
  input.textContent = kind === "codex" ? "Codex fixture draft" : "Chat fixture draft";
  if (kind === "codex") {
    wrapper.setAttribute("data-codex-composer-root", "");
    input.setAttribute("data-codex-composer", "");
    const portal = document.createElement("div");
    portal.setAttribute("data-above-composer-portal", "");
    portal.setAttribute("data-above-composer-conversation-id", "fixture-codex");
    wrapper.append(portal);
  }
  wrapper.append(input);
  region.replaceChildren(wrapper);
  if (mountedOnce) input.focus();
}
function separateDocument() {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "");
  frame.srcdoc = '<div role="textbox" contenteditable="true">Isolated editor fixture</div>';
  region.replaceChildren(frame);
}
const requests = [];
const releases = [];
const jobs = new Map();
window.fixture = {
  mode, separateDocument, requests, releases, hold: false,
  done(id) { jobs.get(id).held = false; },
};
mode("codex");
mountedOnce = startFixture(document, manifest, {mount, report: () => {}}, {
  hostTarget: "desktop", locale: "zh-CN", onLocaleChange: () => () => {},
  storage: { get: async () => ({previewHistory: false}), onChange: () => () => {} },
  backend: { async invoke(method, params) {
    if (method === "getWorkspace") return {ok: true, workspace: {defaultTemplateId: "light",
      templates: [{id: "light", name: "Light", acceptsHistory: false}]}};
    if (method === "startEnhance") {
      requests.push(structuredClone(params));
      const id = String(requests.length);
      jobs.set(id, {held: window.fixture.hold, text: "Fixture rewrite"});
      return {ok: true, id};
    }
    if (method === "pollJob") {
      const job = jobs.get(params.id);
      return job.held ? {ok: true, state: "running"} :
        {ok: true, state: "done", result: {ok: true, text: job.text, usedHistory: false}};
    }
    if (method === "releaseJob") releases.push(params.id);
    return {ok: true};
  }}
});
window.fixture.state = mountedOnce;
</script>
</html>"""


def host_reconciler(bundle):
    text = bundle.read_text(encoding="utf-8")
    match = re.search(
        r"// src/desktop-extension-widget-host\.ts\s*\n(.*?)(?=\n\s*// src/[^\n]+\.ts)",
        text,
        re.DOTALL,
    )
    if not match or "function createDesktopExtensionWidgetHost(" not in match[1]:
        raise RuntimeError("The installed desktop widget section was not found")
    return match[1] + "\n" + HOST_BRIDGE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--plugin", type=Path, required=True)
    args = parser.parse_args()
    module = host_reconciler(args.bundle).encode("utf-8")
    manifest = json.loads((args.plugin / "manifest.json").read_text(encoding="utf-8"))

    class Handler(SimpleHTTPRequestHandler):
        extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}

        def do_GET(self):
            paths = {
                "/fixture": ("text/html; charset=utf-8", HTML.encode("utf-8")),
                "/probe-host.mjs": ("text/javascript; charset=utf-8", module),
            }
            if self.path not in paths:
                if self.path == "/manifest.json" or re.fullmatch(r"/(?:widget|shared)/[a-z0-9_-]+\.(?:mjs|css)", self.path):
                    return super().do_GET()
                return self.send_error(404)
            mime, content = paths[self.path]
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(args.plugin)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 1000, "height": 720})
            page.goto(f"http://127.0.0.1:{server.server_port}/fixture")
            host = page.locator(f'[data-cx-host-widget="{manifest["id"]}"]')
            widget = host.locator(".pe-widget")
            expect(widget).to_be_visible()
            expect(host.locator("[data-wb=toggle]")).to_be_visible()
            assert page.evaluate("fixture.state.mounts") == 1
            widget.locator("[data-action=enhance]").click()
            expect(page.locator(".editor")).to_have_text("Fixture rewrite")
            host.locator("[data-wb=toggle]").click()
            host.locator("[data-wb=restore-result]").click()
            expect(page.locator(".editor")).to_have_text("Codex fixture draft")

            page.evaluate("fixture.mode('chat'); fixture.state.host.refresh()")
            expect(host).to_have_count(1)
            expect(widget.locator("[data-action=enhance]")).to_be_visible()
            widget.locator("[data-action=enhance]").click()
            expect(host.locator("[data-wb=manual] [data-input]")).to_be_focused()
            assert page.evaluate("fixture.requests.length") == 1
            host.locator("[data-wb=close]").click()
            expect(page.locator(".editor")).to_have_text("Chat fixture draft")
            assert page.evaluate("fixture.state.mounts") == 1

            host.locator("[data-wb=toggle]").click()
            host.locator("[data-tab-wb=chat]").click()
            expect(host.locator("[data-wb=coverage]")).to_contain_text("尚未识别")
            host.locator("[data-wb=close]").click()

            page.evaluate("fixture.separateDocument()")
            expect(page.frame_locator("iframe").locator("[role=textbox]")).to_be_visible()
            assert page.evaluate("document.querySelector('iframe').contentDocument === null")
            expect(widget.locator("[data-action=enhance]")).to_be_visible()
            expect(host.locator("[data-wb=toggle]")).to_be_visible()

            page.evaluate("fixture.mode('codex'); fixture.hold=true")
            expect(widget).to_be_visible()
            widget.locator("[data-action=enhance]").click()
            page.wait_for_function("fixture.requests.length === 2")
            page.evaluate("fixture.mode('chat'); fixture.done('2')")
            page.wait_for_function("fixture.releases.includes('2')")
            expect(page.locator(".editor")).to_have_text("Chat fixture draft")
            expect(widget.locator("[data-action=history]")).to_be_hidden()
            assert page.evaluate("fixture.state.mounts") == 1

            page.evaluate("fixture.state.enabled=false; fixture.state.host.refresh()")
            expect(host).to_have_count(0)
            assert page.evaluate("fixture.state.disposals") == 1
            page.evaluate("fixture.mode('codex'); fixture.state.enabled=true; fixture.state.host.refresh()")
            expect(host).to_have_count(1)
            expect(widget).to_be_visible()
            assert page.evaluate("fixture.state.mounts") == 2
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print(json.dumps({
        "version": manifest["version"],
        "codex_write_and_undo": True,
        "same_document_mount_survives": True,
        "unmatched_editor_opens_manual_enhancement": True,
        "map_opens_without_composer_or_session": True,
        "isolated_frame_not_crossed": True,
        "late_result_discarded": True,
        "disable_reenable_exactly_one_widget": True,
        "scope": "Chromium fixture with installed reconciler and plugin",
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
