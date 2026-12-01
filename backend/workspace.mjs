import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { completionUrl, DEFAULT_PROMPT, MAX_PROMPT_LENGTH, normalizeText } from "../shared/settings.mjs";
import { validRates } from "./usage.mjs";
import {
  acceptsHistory, BUILTIN_SAMPLES, BUILTIN_TEMPLATES, failure, legacyTemplate,
  validDraft, validId, validName, validateTemplate,
} from "../shared/templates.mjs";

const initial = { baseUrl: "", model: "", apiFormat: "openai", prompt: DEFAULT_PROMPT, apiKey: "", revision: 0, reasoningEffort: "", capability: null };
const MAX_WORKSPACE_BYTES = 512 * 1024;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validRevision = (value) => Number.isSafeInteger(value) && value >= 0;
const validPrompt = (value) => typeof value === "string" && Boolean(value.trim()) && value.length <= MAX_PROMPT_LENGTH;
const validKey = (value) => typeof value === "string" && value.length <= 4096 && !/[\r\n]/.test(value);

export function modelForm(input, current, { test = false, list = false } = {}) {
  const { baseUrl, model, apiFormat = "openai", apiKey = "", clearApiKey = false } = input ?? {};
  if (!["openai", "anthropic"].includes(apiFormat)) return failure("invalidUrl");
  if (typeof baseUrl !== "string" || baseUrl.length > 2048) return failure("invalidUrl");
  const address = baseUrl.trim();
  let url = "";
  try { if (address || test || list) url = completionUrl(list ? address.replace(/\/models\/?$/,"") : address, apiFormat); } catch { return failure("invalidUrl"); }
  if (!list && (typeof model !== "string" || model.length > 256 || Boolean(url) !== Boolean(model.trim()))) return failure("invalidModel");
  if (!validKey(apiKey) || typeof clearApiKey !== "boolean") return failure("invalidKey");
  return { ok: true, baseUrl: address, url, apiFormat, model:list?"":model.trim(),
    apiKey: url && !clearApiKey ? apiKey.trim() || (current.url === url && current.apiFormat===apiFormat ? current.apiKey : "") : "" };
}

function capabilityFor(config) {
  const value = config.capability;
  return value && value.url === config.url && value.model === config.model && value.revision === config.revision ? value : null;
}

export function publicConfig(config) {
  const capability = capabilityFor(config);
  const efforts = capability && !capability.invalid ? capability.efforts : [];
  return {
    baseUrl: config.baseUrl, model: config.model, apiFormat: config.apiFormat, prompt: config.prompt, hasApiKey: Boolean(config.apiKey),
    revision: config.revision, reasoningEffort: efforts.includes(config.reasoningEffort) ? config.reasoningEffort : "",
    efforts, reasoningInvalid: Boolean(capability?.invalid), prices: config.prices ?? null,
  };
}

async function load(path, validate, maxBytes = 128 * 1024) {
  try {
    const raw = await readFile(path);
    if (raw.length > maxBytes) throw new Error("configuration size");
    const value = JSON.parse(raw.toString("utf8"));
    if (!isObject(value) || !validate(value)) throw new Error("configuration shape");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("configError");
  }
}

export async function atomicWrite(path, directory, data) {
  await mkdir(directory, { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data), { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

export function writeQueue() {
  let tail = Promise.resolve();
  return (operation) => {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  };
}

function emptySpace(prompt) {
  return {
    schemaVersion: 1, revision: 0, defaultTemplateId: prompt ? "legacy" : "light",
    templateOverrides: {}, customTemplates: prompt ? [legacyTemplate(prompt)] : [], samples: [],
  };
}

function viewSpace(space) {
  return {
    schemaVersion: space.schemaVersion, revision: space.revision, defaultTemplateId: space.defaultTemplateId,
    templates: [
      ...BUILTIN_TEMPLATES.map((template) => ({ ...template, ...space.templateOverrides[template.id], builtin: true })),
      ...space.customTemplates,
    ].map((template) => ({ ...template, acceptsHistory: acceptsHistory(template) })),
    samples: [...BUILTIN_SAMPLES, ...space.samples],
  };
}

const builtins = new Set(BUILTIN_TEMPLATES.map(({ id }) => id));
const fixtureIds = new Set(BUILTIN_SAMPLES.map(({ id }) => id));

function validSpace(space) {
  if (space.schemaVersion !== 1 || !validRevision(space.revision) || !isObject(space.templateOverrides) ||
      !Array.isArray(space.customTemplates) || space.customTemplates.length > 16 ||
      !Array.isArray(space.samples) || space.samples.length > 32) return false;
  const templates = new Set(builtins);
  const samples = new Set(fixtureIds);
  function addUnique(set, id) {
    if (!validId(id) || set.has(id)) return false;
    set.add(id);
    return true;
  }
  return Object.entries(space.templateOverrides).every(([id, fields]) => builtins.has(id) && validateTemplate(fields).ok) &&
    space.customTemplates.every((item) => item && addUnique(templates, item.id) && validName(item.name) &&
      (validateTemplate(item).ok || (item.id === "legacy" && validPrompt(item.system) && item.user === "{{history}}{{draft}}"))) &&
    space.samples.every((item) => item && addUnique(samples, item.id) && validName(item.title) && validDraft(item.draft)) &&
    templates.has(space.defaultTemplateId);
}

function applyEdit(space, op) {
  const { type, id } = op ?? {};
  if (type === "setDefault") {
    if (!viewSpace(space).templates.some((item) => item.id === id)) return failure("templateMissing");
    space.defaultTemplateId = id;
  } else if (type === "restoreTemplate" && builtins.has(id)) {
    delete space.templateOverrides[id];
  } else if (type === "saveTemplate" || type === "addTemplate") {
    const checked = validateTemplate(op);
    if (!checked.ok) return checked;
    const { system, user } = checked;
    if (type === "saveTemplate" && builtins.has(id)) {
      space.templateOverrides[id] = { system, user };
    } else if (type === "saveTemplate") {
      const item = space.customTemplates.find((item) => item.id === id);
      if (!item) return failure("templateMissing");
      Object.assign(item, { system, user });
    } else {
      if (!validName(op.name)) return failure("invalidName");
      if (space.customTemplates.length >= 16) return failure("workspaceLimit");
      space.customTemplates.push({ id: randomUUID(), name: op.name.trim(), system, user });
    }
  } else if (type === "deleteTemplate") {
    if (!space.customTemplates.some((item) => item.id === id)) return failure("templateMissing");
    space.customTemplates = space.customTemplates.filter((item) => item.id !== id);
    if (space.defaultTemplateId === id) space.defaultTemplateId = "light";
  } else if (type === "addSample") {
    if (!validName(op.title)) return failure("invalidName");
    if (!validDraft(op.draft)) return failure("invalidDraft");
    if (space.samples.length >= 32) return failure("workspaceLimit");
    space.samples.push({ id: randomUUID(), title: op.title.trim(), draft: normalizeText(op.draft) });
  } else if (type === "deleteSample") {
    if (!space.samples.some((item) => item.id === id)) return failure("sampleMissing");
    space.samples = space.samples.filter((item) => item.id !== id);
  } else {
    return failure("invalidOperation");
  }
  return { ok: true };
}

export function createWorkspace(directory) {
  const profile = join(directory, "model-profile.json");
  const workspace = join(directory, "workspace.json");
  const queueProfile = writeQueue();
  const queueWorkspace = writeQueue();

  async function readConfig() {
    const stored = await load(profile, (value) =>
      ["baseUrl", "model", "apiKey", "prompt"].every((key) => value[key] === undefined || typeof value[key] === "string") &&
      (value.prompt === undefined || validPrompt(value.prompt)) &&
      (value.revision === undefined || validRevision(value.revision)) &&
      (value.reasoningEffort === undefined || typeof value.reasoningEffort === "string") &&
      (value.prices == null || validRates(value.prices)) &&
      (value.capability == null || (isObject(value.capability) && typeof value.capability.url === "string" &&
        typeof value.capability.model === "string" && validRevision(value.capability.revision) &&
        Array.isArray(value.capability.efforts) && value.capability.efforts.length <= 8 &&
        value.capability.efforts.every((effort) => ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(effort)) &&
        (value.capability.invalid === undefined || typeof value.capability.invalid === "boolean"))));
    const config = { ...initial, ...stored };
    const checked = modelForm(config, { url: "", apiKey: "" });
    if (!checked.ok) throw new Error("configError");
    return { ...config, url: checked.url, hasLegacyPrompt: Boolean(stored?.prompt && stored.revision === undefined) ||
      stored?.hasLegacyPrompt === true };
  }

  async function rawSpace(config) {
    const stored = await load(workspace, validSpace, MAX_WORKSPACE_BYTES);
    return stored ?? emptySpace(config.hasLegacyPrompt ? config.prompt : null);
  }

  async function saveConfig(input, getTestedCapability) {
    return queueProfile(async () => {
      const current = await readConfig();
      if (input?.expectedRevision !== undefined && input.expectedRevision !== current.revision) return failure("conflict");
      // v1.2.2 sends its full prompt without a revision. Keep that route usable.
      const oldForm = input?.expectedRevision === undefined && typeof input?.prompt === "string";
      if (!oldForm && input?.expectedRevision === undefined) return failure("conflict");
      const next = modelForm(input, current);
      if (!next.ok) return next;
      if (input.prompt !== undefined && !validPrompt(input.prompt)) return failure("invalidPrompt");
      if (input.prices != null && !validRates(input.prices)) return failure("invalidRates");
      const samePriceTarget = current.url === next.url && current.model === next.model && current.apiFormat === next.apiFormat;
      const prices = next.url ? input.prices === undefined && samePriceTarget ? current.prices : input.prices : null;
      const sameModel = current.url === next.url && current.model === next.model && current.apiKey === next.apiKey;
      const tested = getTestedCapability(input.capabilityToken, next, current.revision);
      const capability = tested ?? (sameModel ? capabilityFor(current) : null);
      const efforts = capability?.invalid ? [] : capability?.efforts ?? [];
      const requested = input.reasoningEffort ?? (sameModel ? current.reasoningEffort : "");
      const reasoningEffort = sameModel || tested ? requested : "";
      if (typeof requested !== "string" || (reasoningEffort && !efforts.includes(reasoningEffort) && !oldForm)) {
        return failure("reasoningUnsupported");
      }
      const revision = current.revision + 1;
      const config = {
        baseUrl: next.baseUrl, model: next.model, apiFormat: next.apiFormat, apiKey: next.apiKey, revision,
        reasoningEffort: efforts.includes(reasoningEffort) ? reasoningEffort : "",
        prompt: input.prompt === undefined ? current.prompt : normalizeText(input.prompt),
        hasLegacyPrompt: current.hasLegacyPrompt || oldForm,
        capability: capability ? { ...capability, revision } : null,
        ...(prices ? { prices: { input: prices.input, output: prices.output } } : {}),
      };
      await atomicWrite(profile, directory, config);
      return { ok: true, config: publicConfig({ ...config, url: next.url }) };
    });
  }

  function invalidateReasoning(config) {
    return queueProfile(async () => {
      const current = await readConfig();
      const capability = capabilityFor(current);
      if (!capability || current.revision !== config.revision || current.reasoningEffort !== config.reasoningEffort) return;
      const { url, ...stored } = current;
      const revision = stored.revision + 1;
      await atomicWrite(profile, directory, { ...stored, revision, capability: { ...capability, revision, invalid: true } });
    });
  }

  async function editSpace(input) {
    return queueWorkspace(async () => {
      const config = await readConfig();
      const space = await rawSpace(config);
      if (input?.expectedRevision !== space.revision) return failure("conflict");
      const outcome = applyEdit(space, input.operation);
      if (!outcome.ok) return outcome;
      space.revision += 1;
      if (Buffer.byteLength(JSON.stringify(space)) > MAX_WORKSPACE_BYTES) return failure("workspaceLimit");
      await atomicWrite(workspace, directory, space);
      return { ok: true, workspace: viewSpace(space) };
    });
  }

  return { readConfig, saveConfig, invalidateReasoning, editSpace, readSpace: async (config) => viewSpace(await rawSpace(config)) };
}
