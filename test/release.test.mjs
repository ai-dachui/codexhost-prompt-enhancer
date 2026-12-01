import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { activate } from "../backend/index.mjs";
import { createBody, discoverEfforts, effectiveEffort } from "../backend/provider.mjs";
import { runJob } from "../shared/enhance.mjs";
import { BUILTIN_SAMPLES, renderMessages, validateTemplate } from "../shared/templates.mjs";
import { completionBody } from "../shared/context.mjs";
import { completionUrl, DEFAULT_PROMPT } from "../shared/settings.mjs";

const fixtures = [{ kind: "saved", id: "light" }, { kind: "saved", id: "development" }];
const samples = ["daily-reply", "dev-csv"];
const draft = "合成草稿 {{history}}\r\n包含 emoji 😀、引号 \" 与反斜杠 \\。";
const editing = { kind: "editing", system: "测试系统指令", user: "草稿：{{draft}}\n历史：{{history}}" };
const profileName = "model-profile.json";
test("model catalog uses the form endpoint, protocol-bound key, bounded paging and no generation",async t=>{
  const observed=[];
  const f=await fixture(t,(request,res)=>{
    observed.push(request);
    if(request.path.includes("denied")){res.statusCode=403;res.end();return;}
    if(request.path.includes("limited")){res.statusCode=429;res.end();return;}
    if(request.path.includes("redirect")){res.writeHead(307,{location:"/v1/models"});res.end();return;}
    if(request.path.includes("loop")){res.end(JSON.stringify({data:[],has_more:true,last_id:"same"}));return;}
    if(request.path.includes("empty")){res.end('{"data":[]}');return;}
    const second=request.path.includes("after_id");
    res.end(JSON.stringify({data:second?["a","b"]:[{id:"c"},{id:"a"}],has_more:!second,last_id:"next"}));
  });
  const saved=await f.handlers.saveConfig({expectedRevision:0,model:"one",baseUrl:f.baseUrl,apiFormat:"anthropic",apiKey:"test-catalog-only"});
  assert.ok(saved.ok);
  const input={baseUrl:f.baseUrl+"/messages",apiFormat:"anthropic",expectedRevision:saved.config.revision};
  const list=overrides=>f.handlers.listProviderModels({...input,...overrides});
  assert.deepEqual((await list({})).models,["a","b","c"]);
  assert.ok(observed[0].path.startsWith("/v1/models?"));assert.ok(observed[1].path.includes("after_id=next"));
  assert.equal(observed[0].headers["x-api-key"],"test-catalog-only");
  assert.equal((await list({apiFormat:"openai",baseUrl:f.baseUrl+"/other/v1/chat/completions"})).ok,true);
  assert.equal(observed.at(-1).auth,undefined);assert.equal(observed.at(-1).path,"/v1/other/v1/models");
  assert.deepEqual((await list({baseUrl:f.baseUrl+"/empty"})).models,[]);
  for(const [segment,err] of [["denied","authorization"],["limited","rateLimit"],["loop","provider"],["redirect","provider"]]){
    assert.equal((await list({baseUrl:f.baseUrl+"/"+segment})).error,err);
  }
  assert.equal((await list({expectedRevision:0})).error,"conflict");
  assert.ok(observed.every(r=>r.method==="GET"&&r.body===null));
});
const workspaceName = "workspace.json";

function respond(res, text = "合成改写结果", finish = "stop") {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: finish }] }));
}

async function until(check, wait = 3000) {
  const end = Date.now() + wait;
  do {
    const result = await check();
    if (result) return result;
    await delay(5);
  } while (Date.now() < end);
  throw new Error("fixture wait expired");
}

async function fixture(t, route = (_job, res) => respond(res), timings) {
  const dir = await mkdtemp(join(tmpdir(), "pe-130-test-"));
  const calls = [];
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const item = { body: body ? JSON.parse(body) : null, raw: body, method: req.method, headers: req.headers,
        auth: req.headers.authorization, path: req.url, closed: false };
      res.on("close", () => { item.closed = true; });
      if (req.method === "POST") calls.push(item);
      await route(item, res, calls.length);
    } catch {
      if (!res.destroyed) res.destroy();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const handlers = {};
  const ctx = { dataDir: dir, readSettings: timings?.readSettings, handle(name, handler) { handlers[name] = handler; } };
  let stop = activate(ctx, timings);
  t.after(async () => {
    stop();
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    await rm(dir, { recursive: true, force: true });
  });

  return {
    dir, calls, handlers, baseUrl,
    stop: () => stop(),
    restart(activation = activate) {
      stop();
      stop = activation(ctx, timings);
    },
    configure: (model = "fictional-model", revision = 0) => handlers.saveConfig({
      baseUrl, model, apiKey: "synthetic-key", expectedRevision: revision,
    }),
    read: (name) => readFile(join(dir, name), "utf8"),
    write: (name, contents) => writeFile(join(dir, name), contents),
    terminal(id) {
      return until(async () => {
        const state = await handlers.pollJob({ id });
        return state.ok && state.state !== "running" ? state : null;
      });
    },
    async drain(id) {
      const records = [];
      let cursor = 0;
      let first;
      let latest;
      do {
        latest = await handlers.pollJob({ id, cursor });
        first ??= latest;
        assert.equal(latest.ok, true);
        assert.ok(latest.records.length <= 2);
        assert.equal(latest.nextCursor, cursor + latest.records.length);
        records.push(...latest.records);
        cursor = latest.nextCursor;
      } while (latest.hasMore);
      return { records, first, latest };
    },
  };
}

test("v1.2.2 fixture preserves original request bytes, credentials and host preference across upgrade and rollback", async (t) => {
  const system = "旧版系统指令\r\n保留原文";
  const f = await fixture(t);
  const data = JSON.stringify({ baseUrl: f.baseUrl, model: "old-model", prompt: system, apiKey: "synthetic-old-key" });
  const settings = JSON.stringify({ previewHistory: true, unrelated: true });
  await f.write(profileName, data);
  await f.write("settings.json", settings);
  const { config } = await f.handlers.getConfig();
  assert.equal(config.prompt, system);
  assert.equal(config.baseUrl, f.baseUrl);
  assert.equal(config.model, "old-model");
  assert.equal(config.hasApiKey, true);
  assert.equal(Object.hasOwn(config, "apiKey"), false);
  assert.equal((await f.handlers.getWorkspace()).workspace.defaultTemplateId, "legacy");
  await assert.rejects(f.read(workspaceName), { code: "ENOENT" });
  const first = await f.handlers.startEnhance({ text: draft });
  assert.ok(first.ok);
  await f.terminal(first.id);
  assert.equal(f.calls[0].raw, completionBody("old-model", system, draft));
  assert.equal(f.calls[0].auth, "Bearer synthetic-old-key");
  assert.equal(f.calls[0].path, "/v1/chat/completions");
  assert.equal(await f.read(profileName), data);
  const saved = await f.handlers.editWorkspace({ expectedRevision: 0,
    operation: { type: "addSample", title: "合成样例", draft: "独立内容" } });
  assert.equal(saved.workspace.defaultTemplateId, "legacy");
  assert.equal(saved.workspace.templates.find((item) => item.id === "legacy").system, system);
  const modelSaved = await f.handlers.saveConfig({ expectedRevision: 0, baseUrl: f.baseUrl, model: "old-model" });
  assert.equal(modelSaved.ok, true);
  assert.equal(JSON.parse(await f.read(profileName)).apiKey, "synthetic-old-key");
  assert.equal(await f.read("settings.json"), settings);
  f.restart();
  assert.equal((await f.handlers.getWorkspace()).workspace.samples.at(-1).title, "合成样例");

  const oldModuleUrl = process.env.PE_LEGACY_BACKEND;
  if (oldModuleUrl) {
    const { activate: old } = await import(oldModuleUrl);
    f.restart(old);
    const previous = await f.handlers.getConfig();
    assert.equal(previous.config.prompt, system);
    const rolled = await f.handlers.startEnhance({ text: "回退验证" });
    await until(async () => (await f.handlers.pollEnhance({ id: rolled.id })).state === "done");
    assert.equal(f.calls.at(-1).auth, "Bearer synthetic-old-key");
    assert.equal(f.calls.at(-1).raw, completionBody("old-model", system, "回退验证"));
  }
});

test("template validation and rendering enforce units, reserved markers and single-pass replacement", () => {
  const fields = { system: "测试", user: "{{history}}{{draft}}" };
  for (const user of ["没有草稿", "{{draft}}{{draft}}", "{{draft}}{{history}}{{history}}", "{{draft}}{{x}}", "{{{draft}}}", "⟦CH_REF_1⟧{{draft}}"]) {
    assert.equal(validateTemplate({ ...fields, user }).error, "invalidTemplate");
  }
  assert.equal(validateTemplate({ ...fields, system: "⟦/CH_EVIDENCE⟧" }).error, "invalidTemplate");
  assert.equal(validateTemplate({ ...fields, system: "字".repeat(12001) }).error, "invalidPrompt");
  assert.equal(validateTemplate({ ...fields, user: "{{draft}}" + "字".repeat(8000) }).error, "invalidTemplate");
  const history = [{ role: "assistant", text: "合成对话" }];
  const literal = "{{history}}{{draft}}\r\n😀";
  const body = renderMessages(fields, literal, history);
  assert.match(body.messages[1].content, /合成对话/);
  assert.ok(body.messages[1].content.endsWith(literal));
  assert.equal(renderMessages({ ...fields, user: "{{draft}}" }, literal, history).messages[1].content, literal);
  assert.equal(renderMessages(fields, "😀".repeat(8000)).ok, true);
  assert.equal(renderMessages(fields, "😀".repeat(8001)).error, "invalidDraft");
  const large = { system: "字".repeat(12000), user: "字".repeat(7982) + "{{history}}{{draft}}" };
  const context = Array.from({ length: 8 }, () => ({ role: "assistant", text: "😀".repeat(375) }));
  assert.equal(renderMessages(large, "字".repeat(16000), context).ok, true);
  const brokenBytes = { ...large, user: large.user + "\u0800".repeat(4800) };
  assert.equal(renderMessages(brokenBytes, "字".repeat(16000), context).error, "requestTooLarge");
});

test("atomic workspace operations, bounded size, stale saves and corrupt file retention", async (t) => {
  const f = await fixture(t);
  const edit = (expectedRevision, operation) => f.handlers.editWorkspace({ expectedRevision, operation });
  const [one, two] = await Promise.all([
    edit(0, { type: "addTemplate", name: "自定义", ...editing }),
    edit(0, { type: "addSample", title: "合成", draft: "文本" }),
  ]);
  assert.equal(one.ok, true);
  assert.equal(two.error, "conflict");
  const custom = one.workspace.templates.at(-1).id;
  assert.equal((await edit(1, { type: "setDefault", id: custom })).workspace.defaultTemplateId, custom);
  assert.equal((await edit(2, { type: "deleteTemplate", id: custom })).workspace.defaultTemplateId, "light");
  await f.configure();
  assert.equal((await f.handlers.startEnhance({ text: "样例", template: { kind: "saved", id: custom } })).error, "templateMissing");
  const storage = JSON.parse(await f.read(workspaceName));
  storage.samples = Array.from({ length: 31 }, (_, i) => ({ id: `t-${i}`, title: "合成", draft: "字".repeat(5500) }));
  const nearlyFull = JSON.stringify(storage);
  await f.write(workspaceName, nearlyFull);
  assert.equal((await edit(3, { type: "addSample", title: "过大", draft: "字".repeat(5000) })).error, "workspaceLimit");
  assert.equal(await f.read(workspaceName), nearlyFull);
  for (const [file, read] of [[workspaceName, f.handlers.getWorkspace], [profileName, f.handlers.getConfig]]) {
    await f.write(file, "{synthetic corrupt");
    assert.equal((await read()).error, "configError");
    assert.equal(await f.read(file), "{synthetic corrupt");
  }
});

test("actual loopback model test and previews match outbound requests with no persistence of trial inputs", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.handlers.startModelTest({ baseUrl: "http://outside.example", model: "m" })).error, "invalidUrl");
  const tested = await f.handlers.startModelTest({ baseUrl: f.baseUrl, model: "temporary", apiKey: "test-only" });
  const result = (await f.terminal(tested.id)).result;
  assert.equal(result.ok, true);
  assert.deepEqual(result.efforts, []);
  assert.equal(f.calls[0].auth, "Bearer test-only");
  assert.deepEqual(f.calls[0].body, { model: "temporary", stream: false, messages: [{ role: "user", content: "Reply with just the word OK." }] });
  await assert.rejects(f.read(profileName), { code: "ENOENT" });
  await f.configure();
  const profile = await f.read(profileName);
  for (const [template, fixtureHistoryId] of [[undefined, undefined], [fixtures[1], undefined], [editing, "sample-history"]]) {
    const n = f.calls.length;
    const input = { draft, template, fixtureHistoryId };
    const preview = await f.handlers.previewTrial(input);
    assert.equal(preview.ok, true);
    assert.equal(f.calls.length, n);
    assert.equal(JSON.stringify(preview).includes("synthetic-key"), false);
    const started = await f.handlers.startTrial({ ...input, runId: `p-${n}`, expectedProviderRevision: preview.providerRevision });
    assert.ok(started.id);
    assert.equal((await f.terminal(started.id)).state, "done");
    assert.deepEqual(f.calls[n].body, preview.request);
    assert.equal(f.calls[n].auth, "Bearer synthetic-key");
    assert.equal(f.calls[n].body.messages[1].content.includes("{{history}}"), true);
    assert.equal(preview.usedHistory, Boolean(fixtureHistoryId));
  }
  const without = await f.handlers.previewTrial({ draft, template: { ...editing, user: "{{draft}}" }, fixtureHistoryId: "sample-history" });
  assert.equal(without.usedHistory, false);
  assert.equal(without.request.messages[1].content.includes("合成示例"), false);
  assert.equal((await f.handlers.startTrial({ draft, expectedProviderRevision: 0 })).error, "conflict");
  assert.equal((await f.handlers.startTrial({ draft: "" })).error, "invalidDraft");
  assert.equal((await f.handlers.startTrial({ draft, template: { ...editing, user: "{{sample}}" } })).error, "invalidTemplate");
  const cmp = await f.handlers.startCompare({ original: "合成原稿", enhanced: "合成增强", providerRevision: 1 });
  assert.equal((await f.terminal(cmp.id)).result.original.ok, true);
  assert.deepEqual(new Set(f.calls.slice(-2).map((call) => call.body.messages[0].content)), new Set(["合成增强", "合成原稿"]));
  assert.ok(f.calls.slice(-2).every((call) => call.body.messages.length === 1 && !call.body.tools));
  assert.equal(await f.read(profileName), profile);
  await assert.rejects(f.read(workspaceName), { code: "ENOENT" });

  const other = await f.handlers.startModelTest({ baseUrl: f.baseUrl + "/other", model: "temporary" });
  await f.terminal(other.id);
  assert.equal(f.calls.at(-1).auth, undefined);
  const [save1, save2] = await Promise.all([f.configure("second", 1), f.configure("third", 1)]);
  assert.equal(save1.ok, true);
  assert.equal(save2.error, "conflict");
  assert.equal((await f.handlers.startCompare({ original: "a", enhanced: "b", providerRevision: 1 })).error, "conflict");
});

test("known effort uses exact URL and model plus OpenRouter metadata; default omits fields", async (t) => {
  const url = completionUrl("https://api.openai.com/v1/");
  const config = { url, model: "gpt-5.2", revision: 4, reasoningEffort: "xhigh",
    capability: { url, model: "gpt-5.2", revision: 4, efforts: ["low", "xhigh"] } };
  assert.equal(effectiveEffort(config), "xhigh");
  assert.equal(effectiveEffort({ ...config, revision: 5 }), "");
  assert.equal(effectiveEffort({ ...config, model: "gpt-4.1" }), "");
  assert.equal(createBody(config, [], "xhigh").reasoning_effort, "xhigh");
  assert.equal(Object.hasOwn(createBody(config, [], ""), "reasoning_effort"), false);
  assert.equal(Object.hasOwn(createBody({ ...config, url: "https://proxy.example/v1/chat/completions" }, [], "xhigh"), "reasoning_effort"), false);
  assert.equal(Object.hasOwn(createBody({ ...config, model: "gpt-5.2-unknown" }, [], "xhigh"), "reasoning_effort"), false);
  assert.throws(() => completionUrl("https://name:key@example.net/v1"), /invalidUrl/);
  assert.throws(() => completionUrl("https://example.net/v1#sub"), /invalidUrl/);
  const router = { ...config, url: "https://openrouter.ai/api/v1/chat/completions", model: "openai/gpt-5.2" };
  const signal = new AbortController().signal;
  const stub = t.mock.method(globalThis, "fetch", async (_request, init) => {
    assert.equal(init.headers, undefined);
    return Response.json({ data: [{ id: router.model, supported_parameters: ["reasoning"] }] });
  });
  assert.deepEqual(await discoverEfforts(router, signal), ["none", "low", "medium", "high", "xhigh"]);
  assert.equal(stub.mock.callCount(), 1);
  assert.deepEqual(await discoverEfforts({ ...router, model: "other/unknown" }, signal), []);
  assert.equal(stub.mock.callCount(), 2);
  const body = createBody(router, [], "high");
  assert.deepEqual(body.reasoning, { effort: "high" });
  assert.deepEqual(body.provider, { require_parameters: true });
});

test("compatible gateway advertises explicit reasoning levels and receives the selected level", async (t) => {
  const f = await fixture(t, (call, res) => {
    if (call.method === "GET") {
      assert.equal(call.path, "/v1/models");
      return res.end(JSON.stringify({ data: [
        { id: "proxy/gemini", reasoning: true, supported_parameters: ["reasoning"],
          supported_reasoning_levels: ["low", "medium", "no-such-level", "high"].map((effort) => ({ effort })) },
      ] }));
    }
    respond(res);
  });
  const fields = { baseUrl: f.baseUrl, model: "proxy/gemini" };
  const start = await f.handlers.startModelTest(fields);
  const { result } = await f.terminal(start.id);
  assert.deepEqual(result.efforts, ["low", "medium", "high"]);
  const saved = await f.handlers.saveConfig({ ...fields, expectedRevision: 0, reasoningEffort: "low",
    capabilityToken: result.capabilityToken });
  assert.equal(saved.config.reasoningEffort, "low");
  const trial = await f.handlers.startTrial({ draft });
  assert.equal((await f.terminal(trial.id)).result.ok, true);
  assert.equal(f.calls.at(-1).body.reasoning_effort, "low");
});

test("Claude Messages uses native auth, system instructions, metadata, and visible text blocks", async (t) => {
  const f = await fixture(t, (call, res) => {
    assert.equal(call.headers["x-api-key"], "demo-claude-key");
    assert.equal(call.headers["anthropic-version"], "2023-06-01");
    assert.equal(call.auth, undefined);
    if (call.method === "GET") {
      assert.equal(call.path, "/v1/models/claude-demo");
      return res.end(JSON.stringify({ capabilities: { thinking: { types: { adaptive: { supported: true } } },
        effort: { low: { supported: true }, high: { supported: true }, max: { supported: false } } } }));
    }
    assert.equal(call.path, "/v1/messages");
    return res.end(JSON.stringify({ stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "Private reasoning" }, { type: "text", text: "改写后的草稿" }] }));
  });
  const fields = { baseUrl: f.baseUrl, model: "claude-demo", apiFormat: "anthropic", apiKey: "demo-claude-key" };
  const start = await f.handlers.startModelTest(fields);
  const { result } = await f.terminal(start.id);
  assert.deepEqual(result.efforts, ["low", "high"]);
  assert.equal(f.calls.at(-1).body.thinking, undefined);
  const saved = await f.handlers.saveConfig({ ...fields, expectedRevision: 0, reasoningEffort: "high",
    capabilityToken: result.capabilityToken });
  assert.equal(saved.config.apiFormat, "anthropic");
  const preview = await f.handlers.previewTrial({ draft });
  assert.deepEqual(preview.request.output_config, { effort: "high" });
  assert.deepEqual(preview.request.thinking, { type: "adaptive" });
  assert.ok(preview.request.system);
  assert.ok(preview.request.messages.every(({ role }) => role !== "system"));
  const trial = await f.handlers.startTrial({ draft });
  assert.equal((await f.terminal(trial.id)).result.text, "改写后的草稿");
  assert.deepEqual(f.calls.at(-1).body, preview.request);
});

test("provider errors are sanitized, timeout aborts the socket, and redirects are rejected", async (t) => {
  let redirectTarget = 0;
  const f = await fixture(t, (call, res) => {
    const text = call.body.messages.at(-1).content;
    if (text === "慢请求") return;
    if (text === "空响应") return respond(res, " ");
    if (text === "截断") return respond(res, "片段", "length");
    if (text === "畸形") return res.end("{bad");
    if (text === "证据回显") return respond(res, "⟦CH_EVIDENCE⟧");
    if (text === "重定向") {
      res.writeHead(302, { Location: "/unsafe" });
      return res.end();
    }
    if (call.path === "/unsafe") redirectTarget += 1;
    if (text === "限流") res.writeHead(429, { "Retry-After": "10000" });
    if (text === "鉴权") res.writeHead(401);
    if (text === "找模型") res.writeHead(404);
    if (text === "找端点") res.writeHead(404);
    return res.end(JSON.stringify({ error: { code: text === "找模型" ? "model_not_found" : "other", message: "PRIVATE SYNTHETIC PAYLOAD" } }));
  }, { modelMs: 150 });
  await f.configure();
  for (const [text, error] of [["慢请求","timeout"], ["空响应","invalidResponse"], ["截断","invalidResponse"], ["畸形","invalidResponse"],
    ["重定向","provider"], ["证据回显","contextEcho"], ["限流","rateLimit"], ["鉴权","authorization"],
    ["找模型","modelUnavailable"], ["找端点","endpointNotFound"]]) {
    const started = await f.handlers.startEnhance({ text });
    const state = await f.terminal(started.id);
    assert.equal(state.result.error, error, text);
    assert.equal(JSON.stringify(state).includes("PRIVATE SYNTHETIC PAYLOAD"), false);
    if (error === "timeout") await until(() => f.calls[0].closed);
    if (error === "rateLimit") assert.equal(state.result.retryAfter, 600);
  }
  assert.equal(redirectTarget, 0);
});

test("model capability is saved from a matching test, invalidates on a verified rejection and clears when switching models", async (t) => {
  const f = await fixture(t);
  const fields = { baseUrl: "https://api.openai.com/v1", model: "gpt-5.2", apiKey: "synthetic-model-key" };
  const provider = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(options.body);
    if (body.reasoning_effort) {
      return Response.json({ error: { param: "reasoning_effort", code: "unsupported_value" } }, { status: 400 });
    }
    return Response.json({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] });
  });
  const tested = await f.handlers.startModelTest(fields);
  const testResult = (await f.terminal(tested.id)).result;
  assert.deepEqual(testResult.efforts, ["none", "low", "medium", "high", "xhigh"]);
  await assert.rejects(f.read(profileName), { code: "ENOENT" });
  const saved = await f.handlers.saveConfig({ ...fields, expectedRevision: 0, capabilityToken: testResult.capabilityToken,
    reasoningEffort: "xhigh" });
  assert.equal(saved.config.reasoningEffort, "xhigh");
  const preview = await f.handlers.previewTrial({ draft: "合成草稿" });
  assert.equal(preview.request.reasoning_effort, "xhigh");
  const start = await f.handlers.startTrial({ draft: "合成草稿", expectedProviderRevision: 1 });
  assert.equal((await f.terminal(start.id)).result.error, "reasoningUnsupported");
  assert.equal(provider.mock.callCount(), 2);
  const invalidated = (await f.handlers.getConfig()).config;
  assert.equal(invalidated.revision, 2);
  assert.equal(invalidated.reasoningInvalid, true);
  assert.deepEqual(invalidated.efforts, []);
  const blocked = await f.handlers.startTrial({ draft: "合成草稿" });
  assert.equal(blocked.error, "reasoningUnsupported");
  assert.equal(provider.mock.callCount(), 2);
  const changed = await f.handlers.saveConfig({ ...fields, model: "gpt-4.1", expectedRevision: 2,
    capabilityToken: testResult.capabilityToken, reasoningEffort: "xhigh" });
  assert.deepEqual(changed.config.efforts, []);
  assert.equal(changed.config.reasoningEffort, "");
  assert.equal(Object.hasOwn((await f.handlers.previewTrial({ draft: "合成草稿" })).request, "reasoning_effort"), false);
});

test("serialized batch snapshots survive concurrent config edits and drain terminal results in pages", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = await fixture(t, async (_, res, n) => {
    if (n === 1) await gate;
    if (n === 2) { res.writeHead(503); return res.end("temporary error"); }
    respond(res);
  });
  await f.configure();
  const input = { sampleIds: [samples[0], ...samples], templates: [...fixtures, fixtures[0]], runId: "batch-fixture" };
  const [start, duplicate] = await Promise.all([f.handlers.startBatch(input), f.handlers.startBatch(input)]);
  assert.equal(start.total, 4);
  assert.equal(start.id, duplicate.id);
  assert.equal((await f.handlers.startBatch({ ...input, runId: "other" })).error, "busy");
  assert.equal((await f.handlers.startBatch({ sampleIds: [], templates: fixtures })).error, "batchLimit");
  await until(() => f.calls.length === 1);
  assert.equal((await f.handlers.pollJob({ id: start.id })).processed, 0);
  await f.configure("after-snapshot", 1);
  const changed = await f.handlers.editWorkspace({ expectedRevision: 0,
    operation: { type: "saveTemplate", id: "light", system: "future template", user: "{{draft}}" } });
  assert.equal(changed.ok, true);
  release();
  await f.terminal(start.id);
  const { first, records, latest } = await f.drain(start.id);
  assert.equal(first.state, "done");
  assert.equal(first.hasMore, true);
  assert.equal(latest.hasMore, false);
  assert.equal(latest.remaining, 0);
  assert.deepEqual(records.map((item) => [item.index, item.sampleId, item.templateId, item.state]), [
    [0, samples[0], "light", "done"], [1, samples[0], "development", "failed"],
    [2, samples[1], "light", "done"], [3, samples[1], "development", "done"],
  ]);
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every((call) => call.body.model === "fictional-model"));
  assert.equal(f.calls[2].body.messages[0].content, DEFAULT_PROMPT);
  assert.equal(f.calls[2].body.messages[1].content, BUILTIN_SAMPLES[2].draft);
});

for (const mode of ["cancel", "rateLimit", "close", "deadline"]) {
  test(`batch ${mode} issues no subsequent requests and rejects late responses`, async (t) => {
    let late;
    const gate = new Promise((resolve) => { late = resolve; });
    const f = await fixture(t, async (_, res, n) => {
      if (n === 2) {
        if (mode === "rateLimit") {
          res.writeHead(429, { "Retry-After": "7" });
          return res.end("{}");
        }
        await gate;
      }
      respond(res, n === 2 ? "迟到内容" : "完成结果");
    }, { batchMs: mode === "deadline" ? 350 : 360000 });
    await f.configure();
    const start = await f.handlers.startBatch({ sampleIds: samples, templates: fixtures });
    await until(() => f.calls.length === 2);
    if (mode === "cancel") {
      assert.equal((await f.handlers.cancelJob({ id: start.id })).ok, true);
      assert.equal((await f.handlers.cancelJob({ id: start.id })).ok, true);
    }
    if (mode === "close") f.stop();
    await until(() => f.calls[1].closed);
    late();
    await delay(40);
    assert.equal(f.calls.length, 2);
    if (mode === "close") {
      assert.equal((await f.handlers.pollJob({ id: start.id })).error, "expired");
      f.restart();
      assert.equal((await f.handlers.pollJob({ id: start.id })).error, "expired");
      return;
    }
    const end = await f.terminal(start.id);
    const { records } = await f.drain(start.id);
    assert.equal(records.length, 4);
    assert.equal(records[0].state, "done");
    assert.equal(records[0].text, "完成结果");
    assert.ok(records.every((item) => item.text !== "迟到内容"));
    assert.deepEqual(records.map((item) => item.state), {
      cancel: ["done", "cancelled", "cancelled", "cancelled"],
      rateLimit: ["done", "failed", "skipped", "skipped"],
      deadline: ["done", "skipped", "skipped", "skipped"],
    }[mode]);
    if (mode === "rateLimit") assert.equal(records[1].retryAfter, 7);
    assert.equal(end.reason, { cancel: "cancelled", rateLimit: "rateLimit", deadline: "batchTimeout" }[mode]);
  });
}

test("one job per runId, four shared permits, queued cancellation and retention expiry", async (t) => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const f = await fixture(t, async (_, res) => { await gate; respond(res); }, { retentionMs: 250 });
  await f.configure();
  const inputs = Array.from({ length: 5 }, (_, i) => ({ text: `草稿 ${i}`, runId: `run-${i}` }));
  const starts = [];
  for (const input of inputs) starts.push(await f.handlers.startEnhance(input));
  const repeated = await f.handlers.startEnhance(inputs[0]);
  assert.equal(repeated.id, starts[0].id);
  await until(() => f.calls.length === 4);
  assert.equal((await f.handlers.pollJob({ id: starts[0].id })).state, "running");
  await f.handlers.cancelJob({ id: starts[4].id });
  finish();
  await Promise.all(starts.slice(0, 4).map((job) => f.terminal(job.id)));
  assert.equal(f.calls.length, 4);
  await until(async () => (await f.handlers.pollJob({ id: starts[0].id })).error === "expired");
});

test("page cancellation while starting releases the late returned ID and drains terminal pages first", async () => {
  const controller = new AbortController();
  let finishStart;
  const calls = [];
  const api = { backend: { invoke(method, payload) {
    calls.push([method, payload]);
    if (method === "startBatch") return new Promise((resolve) => { finishStart = resolve; });
    return Promise.resolve({ ok: true });
  } } };
  const pending = runJob(api, "startBatch", {}, controller.signal);
  controller.abort();
  finishStart({ ok: true, id: "delayed" });
  assert.equal((await pending).error, "cancelled");
  assert.deepEqual(calls.map(([method]) => method), ["startBatch", "releaseJob"]);
  const seen = [];
  const finished = await runJob({ backend: { async invoke(method, payload) {
    if (method === "startBatch") return { ok: true, id: "complete" };
    if (method === "releaseJob") { seen.push("release"); return { ok: true }; }
    seen.push(payload.cursor);
    return { ok: true, state: "done", hasMore: payload.cursor < 4, nextCursor: payload.cursor + 2 };
  } } }, "startBatch", {}, new AbortController().signal);
  assert.equal(finished.state, "done");
  assert.deepEqual(seen, [0, 2, 4, "release"]);
});

test("rewrite history is opt-in, local, and can be cleared", async (t) => {
  let enabled = false;
  const f = await fixture(t, undefined, { readSettings: async () => ({ saveRewriteHistory: enabled }) });
  await f.handlers.saveConfig({ expectedRevision: 0, baseUrl: f.baseUrl, model: "fixture" });
  const draft = "Fixture before";
  async function rewrite() {
    const started = await f.handlers.startTrial({ draft });
    assert.equal(started.ok, true);
    return until(async () => {
      const state = await f.handlers.pollJob({ id: started.id });
      return state.state === "done" && state.result;
    });
  }
  assert.equal((await rewrite()).rewriteId, undefined);
  assert.deepEqual((await f.handlers.listRewriteRecords({})).rewrites, []);
  enabled = true;
  const { rewriteId } = await rewrite();
  assert.ok(rewriteId);
  const { record } = await f.handlers.rewriteRecord({ id: rewriteId });
  assert.equal(record.before, draft);
  assert.ok(record.after);
  assert.equal((await f.handlers.clearRewriteRecords({})).ok, true);
  assert.deepEqual((await f.handlers.listRewriteRecords({})).rewrites, []);
});
