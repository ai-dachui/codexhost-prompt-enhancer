import { randomUUID } from "node:crypto";
import { echoesEvidence, validateEvidence } from "../shared/context.mjs";
import { normalizeText } from "../shared/settings.mjs";
import { failure, FIXTURE_HISTORY, renderMessages, resolveTemplate, validDraft } from "../shared/templates.mjs";
import { createJobs } from "./jobs.mjs";
import { complete, createBody, effectiveEffort } from "./provider.mjs";
import { createWorkspace, modelForm, publicConfig } from "./workspace.mjs";

const FIXED_TEST = [{ role: "user", content: "Reply with just the word OK." }];

export function activate(ctx, timings = {}) {
  const { modelMs = 90000, testMs = 20000 } = timings;
  const storage = createWorkspace(ctx.dataDir);
  const jobs = createJobs(timings);
  const receipts = new Map();
  let closed = false;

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
    return { ok: true, templateId: resolved.template.id, usedHistory: rendered.usedHistory,
      request: createBody(config, rendered.messages, effectiveEffort(config)), providerRevision: config.revision };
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

  function startOne(kind, input, config, prepared) {
    if (!prepared.ok) return prepared;
    return jobs.start(kind, input.runId, async (permit, signal) => {
      const result = await permit(() => execute(config, prepared.request, signal, true));
      return { ...result, providerRevision: config.revision, templateId: prepared.templateId, usedHistory: prepared.usedHistory };
    });
  }

  handle("getConfig", async () => ({ ok: true, config: publicConfig(await storage.readConfig()) }));
  handle("saveConfig", (input) => storage.saveConfig(input, getReceipt));
  handle("getWorkspace", async (input) => {
    const space = await storage.readSpace(await storage.readConfig());
    if (!input.catalog) return { ok: true, workspace: space };
    const templates = space.templates.map(({ id, name, en, acceptsHistory }) => ({ id, name, en, acceptsHistory }));
    return { ok: true, workspace: { revision: space.revision, defaultTemplateId: space.defaultTemplateId, templates } };
  });
  handle("editWorkspace", storage.editSpace);

  handle("startModelTest", async (input) => {
    const existing = jobs.existing("model", input.runId);
    if (existing) return existing;
    const saved = await storage.readConfig();
    const config = modelForm(input.baseUrl === undefined ? saved : input, saved, { test: true });
    if (!config.ok) return config;
    const requested = input.reasoningEffort ?? "";
    const previous = getReceipt(input.capabilityToken, config, saved.revision);
    const efforts = previous?.efforts ?? (config.url === saved.url && config.model === saved.model ? publicConfig(saved).efforts : []);
    if (typeof requested !== "string" || (requested && !efforts.includes(requested))) return failure("reasoningUnsupported");
    return jobs.start("model", input.runId, async (permit, signal) => {
      const body = createBody(config, FIXED_TEST, requested);
      const result = await permit(() => complete(config, body, signal, testMs, true));
      if (signal.aborted) return failure("cancelled");
      return result.ok ? { ...result, capabilityToken: addReceipt(config, saved.revision, result.efforts) } : result;
    });
  });

  handle("startEnhance", async (input) => {
    const existing = jobs.existing("enhance", input.runId);
    if (existing) return existing;
    if (!validDraft(input.text)) return failure("invalidDraft");
    const evidence = validateEvidence(input.evidence);
    if (!evidence.ok) return failure("invalidContext");
    const config = await storage.readConfig();
    const ready = setup(config);
    if (!ready.ok) return ready;
    const space = await storage.readSpace(config);
    return startOne("enhance", input, config, prepare(config, space, { draft: input.text, template: input.template }, evidence.evidence, false));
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
    const bodies = [];
    for (const sampleId of samples) {
      const sample = space.samples.find((item) => item.id === sampleId);
      if (!sample) return failure("sampleMissing");
      for (const [templateId, template] of chosen) {
        const rendered = renderMessages(template, normalizeText(sample.draft));
        if (!rendered.ok) return rendered;
        items.push({ index: items.length, sampleId, templateId });
        bodies.push(createBody(config, rendered.messages, effectiveEffort(config)));
      }
    }
    return jobs.start("batch", input.runId, (index, signal) => execute(config, bodies[index], signal, true), items);
  });

  handle("pollJob", jobs.poll);
  handle("cancelJob", jobs.cancel);
  handle("releaseJob", jobs.release);
  handle("pollEnhance", (input) => jobs.poll(input, true));
  handle("releaseEnhance", jobs.release);
  return () => {
    closed = true;
    receipts.clear();
    jobs.close();
  };
}
