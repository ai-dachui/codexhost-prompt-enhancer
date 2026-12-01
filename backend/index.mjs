import { createHash, randomUUID } from "node:crypto";
import { echoesEvidence, validateEvidence } from "../shared/context.mjs";
import { normalizeText } from "../shared/settings.mjs";
import {
  failure, FIXTURE_HISTORY, renderMessages, resolveTemplate, validDraft,
} from "../shared/templates.mjs";
import { createJobs } from "./jobs.mjs";
import { complete, createBody, effectiveEffort, listProviderModels } from "./provider.mjs";
import { createWorkspace, modelForm, publicConfig } from "./workspace.mjs";
import { registerWorkbench } from "./library.mjs";
import { tokenCounter } from "./tokens.mjs";
import { createRewriteLog } from "./rewrite-log.mjs";
import { pricedUsage } from "./usage.mjs";

const FIXED_TEST = [{ role: "user", content: "Reply with just the word OK." }];

export function activate(ctx, timings = {}) {
  const { modelMs = 90000, testMs = 20000 } = timings;
  const storage = createWorkspace(ctx.dataDir);
  const rewrites = createRewriteLog(ctx.dataDir);
  const jobs = createJobs(timings);
  const receipts = new Map();
  let closed = false;
  const stopping=new AbortController();

  function handle(name, method) {
    ctx.handle(name, async (input) => {
      if (closed) return failure("expired");
      try {
        return await method(input ?? {});
      } catch (error) {
        return failure(error?.message === "configError" ? "configError" : "provider");
      }
    });
  }

  function getReceipt(token, config, revision) {
    const receipt = receipts.get(token);
    return receipt && receipt.url === config.url && receipt.model === config.model && receipt.revision === revision &&
      receipt.apiKey === config.apiKey ? { url: receipt.url, model: receipt.model, revision, efforts: receipt.efforts } : null;
  }

  function addReceipt(config, revision, efforts) {
    if (receipts.size >= 64) receipts.delete(receipts.keys().next().value);
    const token = randomUUID();
    receipts.set(token, { url: config.url, apiKey: config.apiKey, model: config.model, revision, efforts });
    return token;
  }

  function setup(config, expectedRevision) {
    if (expectedRevision !== undefined && expectedRevision !== config.revision) return failure("conflict");
    if (!config.url || !config.model) return failure("setup");
    if (publicConfig(config).reasoningInvalid && config.reasoningEffort) return failure("reasoningUnsupported");
    return { ok: true };
  }

  function prepare(config, space, { draft, template }, evidence, allowEditing) {
    const resolved = resolveTemplate(space, template, allowEditing);
    if (!resolved.ok) return resolved;
    const rendered = renderMessages(resolved.template, draft, evidence);
    if (!rendered.ok) return rendered;
    const request = createBody(config, rendered.messages, effectiveEffort(config));
    const templateName = resolved.template.name ?? "当前编辑";
    const audit = {
      request, templateName, usedHistory: rendered.usedHistory,
      apiFormat: config.apiFormat, endpoint: config.url,
      digest: createHash("sha256").update(JSON.stringify([config.url, config.revision, space.revision, request])).digest("hex"),
    };
    return { ok: true, templateId: resolved.template.id, templateName, usedHistory: rendered.usedHistory, request,
      providerRevision: config.revision, audit };
  }

  async function execute(config, body, signal, enhancement = false) {
    const result = await complete(config, body, signal, modelMs);
    if (signal.aborted) return failure("cancelled");
    if (result.error === "reasoningUnsupported") await storage.invalidateReasoning(config).catch(() => {});
    if (enhancement && result.ok && echoesEvidence(result.text)) {
      return { ...failure("contextEcho"), status: result.status, durationMs: result.durationMs };
    }
    return result;
  }

  function saveRewrite(source, config, templateName, before, result, after, signal) {
    return Promise.resolve(ctx.readSettings?.()).then(settings => settings?.saveRewriteHistory === true && rewrites.append({
      source, templateName, model: result.model ?? config.model, before, after,
      durationMs: result.durationMs, usage: pricedUsage(result.usage, config.prices) ?? null,
    }, signal)).catch(() => undefined);
  }

  function startOne(kind, input, config, prepared) {
    if (!prepared.ok) return prepared;
    return jobs.start(kind, input.runId, async (permit, signal) => {
      const { audit } = prepared;
      const result = await permit(() => execute(config, prepared.request, signal, true));
      const meta = { providerRevision: config.revision, templateId: prepared.templateId, usedHistory: prepared.usedHistory };
      if (!result.ok) return { ...result, ...meta, ...(audit ? { audit } : {}) };
      const before = normalizeText(kind === "enhance" ? input.text : input.draft);
      const rewriteId = await saveRewrite(kind, config, prepared.templateName, before, result, result.text, signal);
      return { ...result, ...meta, audit, ...(rewriteId ? { rewriteId } : {}) };
    });
  }

  registerWorkbench(ctx, handle);
  const counter = tokenCounter();
  handle("countWorkbenchTokens", input => counter.count(input));
  handle("getConfig", async () => ({ ok: true, config: publicConfig(await storage.readConfig()) }));
  handle("saveConfig", (input) => storage.saveConfig(input, getReceipt));
  handle("getWorkspace", async (input) => {
    const space = await storage.readSpace(await storage.readConfig());
    if (!input.catalog) return { ok: true, workspace: space };
    const templates = space.templates.map(({ id, name, en, acceptsHistory }) => ({ id, name, en, acceptsHistory }));
    return { ok: true, workspace: { revision: space.revision, defaultTemplateId: space.defaultTemplateId, templates } };
  });
  handle("editWorkspace", storage.editSpace);
  handle("listRewriteRecords", async () => ({
    ok: true, rewrites: await rewrites.list(), enabled: (await ctx.readSettings?.())?.saveRewriteHistory === true,
  }));
  handle("clearRewriteRecords", async () => {
    await rewrites.clear();
    return { ok: true };
  });
  handle("rewriteRecord", async ({ id }) => {
    const row = await rewrites.get(id);
    return row ? { ok: true, record: row } : failure("expired");
  });
  handle("markRewriteApplied", async ({ id, before, after }) => {
    return { ok: await rewrites.applied(id, before, after) };
  });

  handle("listProviderModels", async input=>{
    const saved=await storage.readConfig();
    if(input.expectedRevision!==saved.revision)return failure("conflict");
    const config=modelForm(input,saved,{list:true});
    return config.ok ? listProviderModels(config,stopping.signal) : config;
  });
  handle("startModelTest", async (input) => {
    const existing = jobs.existing("model", input.runId);
    if (existing) return existing;
    const saved = await storage.readConfig();
    const config = modelForm(input.baseUrl === undefined ? saved : input, saved, { test: true });
    if (!config.ok) return config;
    const requested = input.reasoningEffort ?? "";
    const previous = getReceipt(input.capabilityToken, config, saved.revision);
    const efforts = previous?.efforts ?? (config.url === saved.url && config.model === saved.model && config.apiKey === saved.apiKey
      ? publicConfig(saved).efforts : []);
    if (typeof requested !== "string" || (requested && !efforts.includes(requested))) return failure("reasoningUnsupported");
    return jobs.start("model", input.runId, async (permit, signal) => {
      const body = createBody({ ...config, capability: { url: config.url, model: config.model, efforts } }, FIXED_TEST, requested);
      const result = await permit(() => complete(config, body, signal, testMs, true));
      if (signal.aborted) return failure("cancelled");
      return result.ok ? { ...result, capabilityToken: addReceipt(config, saved.revision, result.efforts) } : result;
    });
  });

  async function prepareEnhancement(input) {
    if (!validDraft(input.text)) return failure("invalidDraft");
    const evidence = validateEvidence(input.evidence);
    if (!evidence.ok) return failure("invalidContext");
    const config = await storage.readConfig();
    const ready = setup(config);
    if (!ready.ok) return ready;
    const space = await storage.readSpace(config);
    return { config, prepared: prepare(config, space, { draft: input.text, template: input.template }, evidence.evidence, false) };
  }

  handle("previewEnhancement", async (input) => {
    const next = await prepareEnhancement(input);
    if (!next.prepared?.ok) return next.prepared ?? next;
    return next.prepared.audit ? { ok: true, audit: next.prepared.audit } : failure("invalidTemplate");
  });

  handle("startEnhance", async (input) => {
    const existing = jobs.existing("enhance", input.runId);
    if (existing) return existing;
    const next = await prepareEnhancement(input);
    if (!next.prepared?.ok) return next.prepared ?? next;
    if (input.previewDigest !== undefined && input.previewDigest !== next.prepared.audit?.digest) return failure("previewChanged");
    return startOne("enhance", input, next.config, next.prepared);
  });

  async function prepareTrial(input) {
    if (input.fixtureHistoryId !== undefined && !Object.hasOwn(FIXTURE_HISTORY, input.fixtureHistoryId)) return failure("invalidContext");
    const config = await storage.readConfig();
    const ready = setup(config, input.expectedProviderRevision);
    if (!ready.ok) return ready;
    const space = await storage.readSpace(config);
    if (input.expectedWorkspaceRevision !== undefined && input.expectedWorkspaceRevision !== space.revision) return failure("conflict");
    const draft = typeof input.draft === "string" ? normalizeText(input.draft) : input.draft;
    if (!validDraft(input.draft)) return failure("invalidDraft");
    return { config, prepared: {
      ...prepare(config, space, { ...input, draft }, FIXTURE_HISTORY[input.fixtureHistoryId], true),
      workspaceRevision: space.revision,
    } };
  }

  handle("previewTrial", async (input) => {
    const trial = await prepareTrial(input);
    return trial.prepared ?? trial;
  });

  handle("startTrial", async (input) => {
    const existing = jobs.existing("trial", input.runId);
    if (existing) return existing;
    const trial = await prepareTrial(input);
    if (trial.prepared?.ok && input.previewDigest !== undefined && input.previewDigest !== trial.prepared.audit?.digest) return failure("previewChanged");
    return trial.prepared ? startOne("trial", input, trial.config, trial.prepared) : trial;
  });

  handle("startCompare", async (input) => {
    const existing = jobs.existing("compare", input.runId);
    if (existing) return existing;
    if (!validDraft(input.original) || !validDraft(input.enhanced) || input.original === input.enhanced) return failure("invalidDraft");
    if (!Number.isSafeInteger(input.providerRevision)) return failure("conflict");
    const config = await storage.readConfig();
    const ready = setup(config, input.providerRevision);
    if (!ready.ok) return ready;
    const [original, enhanced] = [input.original, input.enhanced].map((draft) =>
      createBody(config, [{ role: "user", content: normalizeText(draft) }], effectiveEffort(config)));
    return jobs.start("compare", input.runId, async (permit, signal) => {
      const [before, after] = await Promise.all([original, enhanced].map((body) => permit(() => execute(config, body, signal))));
      return { ok: true, original: before, enhanced: after };
    });
  });

  handle("startBatch", async (input) => {
    const existing = jobs.existing("batch", input.runId);
    if (existing) return existing;
    if (!Array.isArray(input.sampleIds) || !Array.isArray(input.templates) || input.sampleIds.length > 128 ||
      input.templates.length > 128 || input.sampleIds.some((id) => typeof id !== "string" || id.length > 80)) return failure("batchLimit");
    const samples = [...new Set(input.sampleIds)];
    if (!samples.length || !input.templates.length || samples.length > 20) return failure("batchLimit");
    if (input.templates.length > 1 && input.templates.some((template) => template?.kind !== "saved")) return failure("invalidTemplate");
    const config = await storage.readConfig();
    const ready = setup(config, input.expectedProviderRevision);
    if (!ready.ok) return ready;
    const space = await storage.readSpace(config);
    const chosen = new Map();
    for (const ref of input.templates) {
      const resolved = resolveTemplate(space, ref, true);
      if (!resolved.ok) return resolved;
      chosen.set(resolved.template.id, resolved.template);
    }
    if (chosen.size > 4 || chosen.size * samples.length > 40) return failure("batchLimit");
    const items = [];
    const requests = [];
    for (const sampleId of samples) {
      const sample = space.samples.find((item) => item.id === sampleId);
      if (!sample) return failure("sampleMissing");
      for (const [templateId, template] of chosen) {
        const before = normalizeText(sample.draft);
        const rendered = renderMessages(template, before);
        if (!rendered.ok) return rendered;
        items.push({ index: items.length, sampleId, templateId });
        requests.push({ before, templateName: template.name ?? "当前编辑",
          body: createBody(config, rendered.messages, effectiveEffort(config)) });
      }
    }
    return jobs.start("batch", input.runId, async (index, signal) => {
      const { before, templateName, body } = requests[index];
      const result = await execute(config, body, signal, true);
      if (result.ok) await saveRewrite("batch", config, templateName, before, result, result.text, signal);
      return result;
    }, items);
  });

  handle("pollJob", jobs.poll);
  handle("cancelJob", jobs.cancel);
  handle("releaseJob", jobs.release);
  handle("pollEnhance", (input) => jobs.poll(input, true));
  handle("releaseEnhance", jobs.release);
  return () => {
    closed = true;
    stopping.abort();
    receipts.clear();
    counter.close();
    jobs.close();
  };
}
