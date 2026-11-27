import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { activate } from "../backend/index.mjs";
import {
  codePointLength,
  completionBody,
  echoesEvidence,
  identityHolds,
  readScopedContext,
  sameMessages,
  takeRecent,
  validateEvidence,
} from "../shared/context.mjs";
import { readReferencePlan } from "../shared/references.mjs";
import { requestEnhancement } from "../shared/enhance.mjs";

class TextNode {
  constructor(value, doc) {
    this.nodeType = 3;
    this.nodeValue = String(value);
    this.data = this.nodeValue;
    this.textContent = this.nodeValue;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.parentElement = null;
    this.childNodes = [];
    this.isConnected = true;
  }
}

class Element {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.attributes = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.parentElement = null;
    this.isConnected = true;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  getAttributeNames() {
    return [...this.attributes.keys()];
  }

  get children() {
    return this.childNodes.filter((node) => node.nodeType === 1);
  }

  append(...nodes) {
    for (const node of nodes.flat()) {
      const child = typeof node === "string" || typeof node === "number" ? new TextNode(node, this.ownerDocument) : node;
      child.parentNode = this;
      child.parentElement = this;
      this.childNodes.push(child);
    }
  }

  get textContent() {
    return this.childNodes.map((node) => node.textContent ?? "").join("");
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let node = this;
    while (node?.nodeType === 1) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  contains(other) {
    let node = other;
    while (node) {
      if (node === this) return true;
      node = node.parentNode;
    }
    return false;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  getClientRects() {
    return this.closest('[hidden], [aria-hidden="true"], [inert]') ? [] : [{}];
  }
}

class Document {
  createTreeWalker(root, whatToShow, filter) {
    const nodes = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        const bit = child.nodeType === 1 ? 1 : child.nodeType === 3 ? 4 : 0;
        if (bit && (whatToShow & bit)) {
          const verdict = filter.acceptNode(child);
          if (verdict === 1) nodes.push(child);
          if (verdict !== 2 && child.nodeType === 1) walk(child);
        } else if (child.nodeType === 1) walk(child);
      }
    };
    walk(root);
    let index = 0;
    return { nextNode() { return nodes[index++] ?? null; } };
  }
}

function matchesCompound(element, compound) {
  const attrs = [];
  const tag = compound.replace(/\[[^\]]+\]/g, (token) => {
    attrs.push(token.slice(1, -1));
    return "";
  }).trim();
  if (tag && tag !== "*" && element.tagName !== tag.toUpperCase()) return false;
  return attrs.every((attr) => {
    const eq = attr.indexOf("=");
    if (eq === -1) return element.hasAttribute(attr);
    const name = attr.slice(0, eq);
    const value = attr.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
    return element.getAttribute(name) === value;
  });
}

function matchesComplex(element, complex) {
  const parts = complex.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || !matchesCompound(element, parts.at(-1))) return false;
  let cursor = element.parentElement;
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    while (cursor && !matchesCompound(cursor, parts[index])) cursor = cursor.parentElement;
    if (!cursor) return false;
    cursor = cursor.parentElement;
  }
  return true;
}

function matchesSelector(element, selector) {
  return selector.split(",").some((part) => matchesComplex(element, part.trim()));
}

function h(doc, tag, attrs = {}, ...children) {
  const element = new Element(tag, doc);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== false && value != null) element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children);
  return element;
}

function editor(doc, kind) {
  return kind === "web"
    ? h(doc, "div", { "data-composer-input": "", role: "textbox", contenteditable: "true" })
    : h(doc, "div", { "data-codex-composer": "", role: "textbox", contenteditable: "true" });
}

function desktopFixture(doc) {
  const input = editor(doc, "desktop");
  input.__reactFiber$test = { conversationId: "fiber-secret" };
  const portal = h(doc, "div", {
    "data-above-composer-portal": "",
    "data-above-composer-conversation-id": "visible-thread",
  });
  const root = h(doc, "div", { "data-codex-composer-root": "" }, portal, input);
  const hiddenInput = editor(doc, "desktop");
  const hidden = h(doc, "div", { hidden: "" },
    h(doc, "div", { "data-codex-composer-root": "" },
      h(doc, "div", { "data-above-composer-portal": "", "data-above-composer-conversation-id": "hidden-thread" }),
      hiddenInput),
    h(doc, "div", { "data-local-conversation-user-anchor": "", "data-history-message-id": "hidden" },
      h(doc, "div", { "data-user-message-bubble": "" }, "hidden user")));
  const timeline = h(doc, "div", {
    "data-app-action-timeline-scroll": "",
    "data-response-annotation-conversation": "visible-thread",
  },
    h(doc, "div", { "data-virtualized-turn": "" },
      h(doc, "div", { "data-local-conversation-user-anchor": "", "data-history-message-id": "h1" },
        "chrome",
        h(doc, "div", { "data-user-message-bubble": "" }, "desk user", h(doc, "button", {}, "Copy"))),
      h(doc, "div", { "data-local-conversation-user-anchor": "" },
        h(doc, "div", { "data-user-message-bubble": "" }, "no key user")),
      h(doc, "div", { style: "display: none" },
        h(doc, "div", { "data-local-conversation-user-anchor": "", "data-history-message-id": "css" },
          h(doc, "div", { "data-user-message-bubble": "" }, "css hidden"))),
      h(doc, "div", { "data-message-author-role": "system" }, "system desk"),
      h(doc, "div", { "data-turn-key": "k1" },
        h(doc, "div", { "data-local-conversation-final-assistant": "" },
          "desk answer",
          h(doc, "div", { "data-tool-call": "" }, "tool body"))),
      h(doc, "div", { "data-local-conversation-final-assistant": "" }, "no key answer"),
      h(doc, "div", { "data-local-conversation-final-assistant": "", "data-streaming": "" }, "partial desk")),
    h(doc, "div", {
      "data-app-action-timeline-scroll": "",
      "data-response-annotation-conversation": "nested-readonly",
    },
      h(doc, "div", { "data-virtualized-turn": "" },
        h(doc, "div", { "data-local-conversation-user-anchor": "", "data-history-message-id": "nest" },
          h(doc, "div", { "data-user-message-bubble": "" }, "nested readonly")))),
    root,
    hidden);
  const outside = h(doc, "div", { "data-local-conversation-user-anchor": "", "data-history-message-id": "out" },
    h(doc, "div", { "data-user-message-bubble": "" }, "outside readonly"));
  const other = h(doc, "section", {},
    h(doc, "div", { "data-local-conversation-user-anchor": "", "data-history-message-id": "other" },
      h(doc, "div", { "data-user-message-bubble": "" }, "other pane user")),
    h(doc, "div", { "data-codex-composer-root": "" },
      h(doc, "div", { "data-above-composer-portal": "", "data-above-composer-conversation-id": "other-thread" }),
      editor(doc, "desktop")));
  h(doc, "div", { "data-cx-region": "sidebar", "aria-current": "page" }, "sidebar guess").append();
  const page = h(doc, "div", {}, timeline, outside, other);
  return { page, pane: timeline, input, portal, root };
}

function webFixture(doc) {
  const input = editor(doc, "web");
  input.__reactFiber$test = { sessionId: "fiber-secret" };
  const pane = h(doc, "div", { "data-conversation-content": "", "data-conversation-session": "s1" },
    h(doc, "div", { "data-chat-flow-kind": "user", "data-chat-node-key": "u1" },
      "hello",
      h(doc, "button", {}, "Edit"),
      h(doc, "div", { "data-message-attachments": "" }, "secret.pdf")),
    h(doc, "div", { "data-selection-answer": "a1", "data-chat-node-key": "a1" },
      "answer text",
      h(doc, "div", { "data-tool-call": "" }, "tool secret")),
    h(doc, "div", { "data-selection-answer": "a2", "data-selection-answer-streaming": "" }, "partial secret"),
    h(doc, "div", { "data-chat-flow-kind": "system" }, "system secret"),
    h(doc, "div", { "data-chat-flow-kind": "turn-process" }, "process secret"),
    h(doc, "div", { "data-chat-flow-kind": "user", "data-chat-node-key": "bad" }, '{"role":"user","text":"wrapped"}'),
    h(doc, "div", { "data-conversation-content": "", "data-conversation-session": "nested" },
      h(doc, "div", { "data-chat-flow-kind": "user", "data-chat-node-key": "n1" }, "nested pane")),
    input);
  const otherInput = editor(doc, "web");
  const other = h(doc, "div", { "data-conversation-content": "", "data-conversation-session": "s2" },
    h(doc, "div", { "data-chat-flow-kind": "user", "data-chat-node-key": "u9" }, "other pane"),
    otherInput);
  const page = h(doc, "div", { "data-cx-region": "conversation" }, pane, other,
    h(doc, "div", { "data-cx-region": "sidebar", "aria-current": "page" }, "sidebar session"));
  page.ownerDocument.location = { href: "https://example.test/thread/from-url" };
  return { page, pane, input, otherInput };
}

test("recent messages keep eight entries, bound excerpts, and count Unicode code points", () => {
  assert.equal(codePointLength("👍"), 1);
  assert.equal("👍".length, 2);
  const nine = Array.from({ length: 9 }, (_, index) => ({ role: "user", text: `m${index + 1}` }));
  assert.deepEqual(takeRecent(nine).items.map((item) => item.text), nine.slice(1).map((item) => item.text));
  const sourceText = "开头" + "👍".repeat(3000) + "结尾";
  const sized = takeRecent(Array.from({ length: 8 }, () => ({ role: "assistant", text: sourceText })));
  assert.equal(sized.items.length, 8);
  assert.equal(sized.items[0].sourceText, sourceText);
  assert.match(sized.items[0].text, /^开头.*\n…\n.*结尾$/su);
  assert.ok(sized.items.every((item) => codePointLength(item.text) === 375));
  assert.equal(sized.items.reduce((total, item) => total + codePointLength(item.text), 0), 3000);
  assert.equal(validateEvidence(sized.items.map(({ role, text }) => ({ role, text }))).ok, true);
  assert.equal(validateEvidence([{ role: "user", text: "👍".repeat(376) }]).ok, false);
  assert.equal(validateEvidence([{ role: "tool", text: "x" }]).ok, false);
  assert.equal(validateEvidence([{ role: "user", text: "x", extra: true }]).ok, false);
  assert.equal(validateEvidence(Array.from({ length: 9 }, () => ({ role: "user", text: "x" }))).ok, false);
});

test("disabled context keeps the previous request bytes and system prompt", () => {
  const model = "local-model";
  const prompt = "SYSTEM PROMPT";
  const text = "草稿 $skill";
  const bare = JSON.stringify({
    model,
    stream: false,
    messages: [
      { role: "system", content: prompt },
      { role: "user", content: text },
    ],
  });
  assert.equal(completionBody(model, prompt, text), bare);
  assert.equal(completionBody(model, prompt, text, null), bare);
  assert.equal(completionBody(model, prompt, text, []), bare);
  const withEvidence = JSON.parse(completionBody(model, prompt, text, [
    { role: "assistant", text: "文件是 src/app.ts" },
    { role: "user", text: "继续改它" },
  ]));
  assert.equal(withEvidence.messages[0].content, prompt);
  assert.equal(withEvidence.messages[1].content.endsWith(text), true);
  assert.equal(withEvidence.messages[1].content.includes("文件是 src/app.ts"), true);
  assert.match(withEvidence.messages[1].content, /unknown/);
  assert.match(withEvidence.messages[1].content, /保持未知/);
  assert.equal(withEvidence.messages[1].content.indexOf("继续改它") < withEvidence.messages[1].content.lastIndexOf(text), true);
});

test("skill and link placeholders stay outside the evidence wrapper", () => {
  const doc = new Document();
  const chip = h(doc, "span", { "data-composer-chip": "", "agent-mention-display-name": "$skill" }, "$skill");
  const draft = h(doc, "div", {}, chip, " 请总结 https://example.com/a");
  const plan = readReferencePlan(draft, "请总结 https://example.com/a", "zh-CN");
  assert.equal(plan.kind, "rich");
  const parsed = JSON.parse(completionBody("m", "KEEP", plan.request, [{ role: "user", text: "上次提到 $skill" }]));
  assert.equal(parsed.messages[0].content, "KEEP");
  assert.equal(parsed.messages[1].content.endsWith(plan.request), true);
  assert.match(plan.request, /\$skill/);
  assert.match(plan.request, /CH_REF_1/);
  const rewritten = plan.decode('["整理 ⟦CH_REF_1⟧"]');
  assert.equal(rewritten[0].replacement, "整理 https://example.com/a");
  assert.equal(echoesEvidence("整理 https://example.com/a"), false);
  assert.equal(echoesEvidence('请改 src/app.ts'), false);
  assert.equal(echoesEvidence('[{"role":"user","text":"x"}]'), true);
  assert.equal(echoesEvidence("结果 ⟦CH_EVIDENCE⟧"), true);
});

test("web scope ignores other panes, chrome, and unfinished output", () => {
  const doc = new Document();
  const { pane, input, otherInput } = webFixture(doc);
  const read = readScopedContext(input, "web");
  assert.equal(read.ok, true);
  assert.equal(read.identity.sessionId, "s1");
  assert.deepEqual(read.items.map((item) => item.text), ["hello", "answer text"]);
  assert.equal(read.items.some((item) => /secret|partial|system|process|sidebar|other pane|nested pane|wrapped|fiber-secret/.test(item.text)), false);
  const other = readScopedContext(otherInput, "web");
  assert.deepEqual(other.items.map((item) => item.text), ["other pane"]);
  input.append(h(doc, "span"));
  const second = editor(doc, "web");
  pane.append(second);
  assert.equal(readScopedContext(input, "web").reason, "unrecognized");
  second.remove = () => {};
  pane.childNodes.pop();
  second.parentNode = null;
  second.parentElement = null;
  pane.setAttribute("data-conversation-session", "s9");
  assert.equal(identityHolds(input, "web", read.identity), false);
  const fresh = readScopedContext(input, "web");
  const longNode = fresh.items[0].node.childNodes[0];
  longNode.nodeValue = "头".repeat(190) + "原中间" + "尾".repeat(190);
  const excerpt = readScopedContext(input, "web");
  assert.equal(sameMessages(excerpt.identity.container, excerpt.items), true);
  longNode.nodeValue = "头".repeat(190) + "新中间" + "尾".repeat(190);
  assert.equal(sameMessages(excerpt.identity.container, excerpt.items), false);
  fresh.items[0].node.childNodes[0].nodeValue = "changed hello";
  assert.equal(sameMessages(fresh.identity.container, fresh.items), false);
  fresh.items[0].node.childNodes[0].nodeValue = "hello";
  fresh.items[0].node.setAttribute("data-chat-node-key", "moved");
  assert.equal(sameMessages(fresh.identity.container, fresh.items), false);
  fresh.items[0].node.isConnected = false;
  assert.equal(sameMessages(fresh.identity.container, fresh.items), false);
});

test("desktop scope uses this composer id and ignores hidden composers", () => {
  const doc = new Document();
  const { input, portal, root, pane } = desktopFixture(doc);
  const read = readScopedContext(input, "desktop");
  assert.equal(read.ok, true);
  assert.equal(read.identity.sessionId, "visible-thread");
  assert.deepEqual(read.items.map((item) => [item.role, item.text]), [
    ["user", "desk user"],
    ["assistant", "desk answer"],
  ]);
  assert.equal(read.items.some((item) => /chrome|Copy|tool body|partial|system|hidden|no key|css hidden|other pane|nested readonly|outside readonly|sidebar|fiber/.test(item.text)), false);
  const userAnchor = read.items[0].node.closest("[data-local-conversation-user-anchor]");
  const turn = read.items[1].node.closest("[data-turn-key]");
  userAnchor.setAttribute("data-history-message-id", "h1b");
  assert.equal(sameMessages(read.identity.container, read.items), false);
  userAnchor.setAttribute("data-history-message-id", "h1");
  turn.setAttribute("data-turn-key", "k2");
  assert.equal(sameMessages(read.identity.container, read.items), false);
  turn.setAttribute("data-turn-key", "k1");
  assert.equal(sameMessages(read.identity.container, read.items), true);
  portal.setAttribute("data-above-composer-conversation-id", "switched");
  assert.equal(identityHolds(input, "desktop", read.identity), false);
  portal.removeAttribute("data-above-composer-conversation-id");
  assert.equal(readScopedContext(input, "desktop").reason, "unrecognized");
  portal.setAttribute("data-above-composer-conversation-id", "draft-local");
  assert.equal(readScopedContext(input, "desktop").reason, "unrecognized");
  portal.setAttribute("data-above-composer-conversation-id", "visible-thread");
  pane.removeAttribute("data-app-action-timeline-scroll");
  assert.equal(readScopedContext(input, "desktop").reason, "unrecognized");
  pane.setAttribute("data-app-action-timeline-scroll", "");
  pane.setAttribute("data-response-annotation-conversation", "other-thread");
  assert.equal(readScopedContext(input, "desktop").reason, "unrecognized");
  pane.setAttribute("data-response-annotation-conversation", "visible-thread");
  const extra = editor(doc, "desktop");
  root.parentElement.append(extra);
  assert.equal(readScopedContext(input, "desktop").reason, "unrecognized");
});

test("backend validates evidence and does not store it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "prompt-enhancer-"));
  const profile = join(dir, "model-profile.json");
  const prompt = "SYSTEM-KEEP";
  const saved = JSON.stringify({ baseUrl: "http://127.0.0.1:9/v1", model: "fixture-model", prompt, apiKey: "" });
  const { writeFile } = await import("node:fs/promises");
  await writeFile(profile, saved);
  const bodies = [];
  let notifiedBlocked;
  const blocked = new Promise((resolve) => { notifiedBlocked = resolve; });
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    bodies.push(init.body);
    if (JSON.parse(init.body).messages[1].content === "等待取消的草稿") {
      notifiedBlocked(init.signal);
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    }
    return { ok: true, status: 200, async json() { return { choices: [{ message: { content: "改写结果" } }] }; } };
  };
  const handlers = {};
  let stop = () => {};
  try {
    stop = await activate({ dataDir: dir, handle(name, fn) { handlers[name] = fn; } });
    const rejected = await handlers.startEnhance({ text: "草稿", evidence: [{ role: "tool", text: "x" }] });
    assert.equal(rejected.error, "invalidContext");
    assert.equal(bodies.length, 0);
    const plain = await handlers.startEnhance({ text: "当前草稿" });
    const plainStatus = await settle(handlers, plain.id);
    assert.equal(plainStatus.result.text, "改写结果");
    assert.equal(bodies[0], completionBody("fixture-model", prompt, "当前草稿"));
    const evidence = [{ role: "assistant", text: "事实是端口 4400" }];
    const withContext = await handlers.startEnhance({ text: "当前草稿", evidence });
    await settle(handlers, withContext.id);
    const parsed = JSON.parse(bodies[1]);
    assert.equal(parsed.messages[0].content, prompt);
    assert.equal(parsed.messages[1].content.endsWith("当前草稿"), true);
    assert.equal(parsed.messages[1].content.includes("事实是端口 4400"), true);
    const pending = await handlers.startEnhance({ text: "等待取消的草稿" });
    const fetchSignal = await blocked;
    assert.equal(fetchSignal.aborted, false);
    await handlers.releaseEnhance({ id: pending.id });
    assert.equal(fetchSignal.aborted, true);
    assert.equal((await handlers.pollEnhance({ id: pending.id })).error, "expired");
    assert.equal(await readFile(profile, "utf8"), saved);
  } finally {
    globalThis.fetch = original;
    stop?.();
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancelling during a poll releases the job immediately and ignores its late result", async () => {
  const controller = new AbortController();
  const calls = [];
  let finishPoll;
  let startedPolling;
  const polling = new Promise((resolve) => { startedPolling = resolve; });
  const api = { backend: { async invoke(method, params) {
    calls.push([method, params]);
    if (method === "startEnhance") return { ok: true, id: "test-job" };
    if (method === "pollEnhance") {
      return new Promise((resolve) => { finishPoll = resolve; startedPolling(); });
    }
    return { ok: true };
  } } };
  const pending = requestEnhancement(api, "草稿", controller.signal);
  await polling;
  controller.abort();
  assert.deepEqual(calls.at(-1), ["releaseEnhance", { id: "test-job" }]);
  finishPoll({ ok: true, state: "done", result: { ok: true, text: "迟到的结果" } });
  assert.deepEqual(await pending, { ok: false, error: "cancelled" });
  assert.equal(calls.filter(([method]) => method === "releaseEnhance").length, 1);
});

async function settle(handlers, id) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const status = await handlers.pollEnhance({ id });
    if (status.state === "done") return status;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("enhancement did not finish");
}
