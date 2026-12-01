import { MAX_DRAFT_LENGTH, normalizeText } from "../shared/settings.mjs";
import { failure } from "../shared/templates.mjs";
import { providerUsage } from "./usage.mjs";

const STANDARD = ["low", "medium", "high"];
const GPT5 = ["minimal", ...STANDARD];
const GPT51 = ["none", ...STANDARD];
const GPT52 = [...GPT51, "xhigh"];
const EFFORTS = ["none", "minimal", ...STANDARD, "xhigh", "max"];
const MODEL_EFFORTS = new Map([
  ...["o3", "o4-mini"].map((id) => [id, STANDARD]),
  ...["gpt-5", "gpt-5-mini", "gpt-5-nano"].map((id) => [id, GPT5]),
  ...["gpt-5.1", "gpt-5.1-2025-11-13"].map((id) => [id, GPT51]),
  ...["gpt-5.2", "gpt-5.2-2025-12-11"].map((id) => [id, GPT52]),
]);
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const GEMINI_EFFORTS = new Map([
  ...["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.1-pro-preview", "gemini-4-argon", "gemini-4-carbon"]
    .map((id) => [id, STANDARD]),
  ...["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-3-flash-preview"]
    .map((id) => [id, GPT5]),
  ...["gemini-4-hydrogen", "gemini-4-neon"].map((id) => [id, [...STANDARD, "xhigh"]]),
]);

function knownEfforts(config) {
  if (config.url === OPENAI_URL) return MODEL_EFFORTS.get(config.model) ?? [];
  if (config.url === OPENROUTER_URL && config.model.startsWith("openai/")) {
    return MODEL_EFFORTS.get(config.model.slice("openai/".length)) ?? [];
  }
  return [];
}

export function createBody(config, messages, reasoningEffort = config.reasoningEffort) {
  const capability = config.capability;
  const levels = capability && capability.url === config.url && capability.model === config.model
    ? capability.efforts : knownEfforts(config);
  const effort = levels.includes(reasoningEffort) ? reasoningEffort : "";
  if (config.apiFormat === "anthropic") {
    const system = messages.filter(({ role }) => role === "system").map(({ content }) => content).join("\n\n");
    return {
      model: config.model, max_tokens: 8192,
      ...(system ? { system } : {}),
      messages: messages.filter(({ role }) => role !== "system"),
      ...(effort ? { thinking: { type: "adaptive" }, output_config: { effort } } : {}),
    };
  }
  const body = { model: config.model, stream: false, messages };
  if (!effort) return body;
  if (config.url === OPENROUTER_URL) return { ...body, reasoning: { effort }, provider: { require_parameters: true } };
  return { ...body, reasoning_effort: effort };
}

export function effectiveEffort(config) {
  const { capability, reasoningEffort } = config;
  return capability && capability.url === config.url && capability.model === config.model &&
    capability.revision === config.revision && !capability.invalid &&
    capability.efforts.includes(reasoningEffort) ? reasoningEffort : "";
}

export async function discoverEfforts(config, signal) {
  if (config.url === OPENAI_URL) return knownEfforts(config);
  const anthropic = config.apiFormat === "anthropic";
  if (!anthropic && /^https:\/\/generativelanguage\.googleapis\.com\/v1(?:beta)?\/openai\/chat\/completions$/.test(config.url)) {
    return GEMINI_EFFORTS.get(config.model) ?? [];
  }
  if (!anthropic && /^https:\/\/(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com\/v1\/projects\/[^/]+\/locations\/[^/]+\/endpoints\/openapi\/chat\/completions$/.test(config.url)) {
    return GEMINI_EFFORTS.get(config.model.replace(/^google\//, "")) ?? [];
  }
  if (anthropic && !/^[a-zA-Z0-9_-]+$/.test(config.model)) return [];
  const url = config.url.replace(/\/(?:chat\/completions|messages)$/, "/models") +
    (anthropic ? `/${encodeURIComponent(config.model)}` : "");
  try {
    const reply = await fetch(url, { redirect: "error", signal,
      ...(config.url === OPENROUTER_URL ? {} : { headers: providerHeaders(config) }) });
    if (!reply.ok) {
      await reply.body?.cancel();
      return [];
    }
    const data = await readJson(reply, 8 * 1024 * 1024);
    if (anthropic) {
      const capabilities = data?.capabilities;
      if (capabilities?.thinking?.types?.adaptive?.supported !== true) return [];
      return EFFORTS.filter((effort) => capabilities.effort?.[effort]?.supported === true);
    }
    const model = Array.isArray(data?.data) && data.data.find((item) => item?.id === config.model);
    if (!Array.isArray(model?.supported_parameters)) return [];
    const params = model.supported_parameters;
    if (config.url === OPENROUTER_URL && params.some((param) => param === "reasoning" || param === "reasoning_effort")) {
      const advertised = model.reasoning?.supported_efforts;
      return Array.isArray(advertised) ? EFFORTS.filter((effort) => advertised.includes(effort)) :
        GEMINI_EFFORTS.get(config.model.replace(/^google\//, "")) && config.model.startsWith("google/")
          ? GEMINI_EFFORTS.get(config.model.slice(7)) : knownEfforts(config);
    }
    if (params.includes("reasoning_effort") || (params.includes("reasoning") && model.reasoning === true &&
        Array.isArray(model.supported_reasoning_levels))) {
      const levels = Array.isArray(model.supported_reasoning_levels)
        ? model.supported_reasoning_levels.map((level) => level?.effort)
        : model.reasoning_levels;
      return Array.isArray(levels) ? EFFORTS.filter((effort) => levels.includes(effort)) : [];
    }
    return [];
  } catch {
    return [];
  }
}

function providerHeaders(config) {
  const headers = { "Content-Type": "application/json" };
  if (config.apiFormat === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (config.apiKey) headers["x-api-key"] = config.apiKey;
  } else if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
}

async function readJson(response, limit) {
  // The provider never exposes raw response content to an RPC caller.
  if (!response.body?.getReader) return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limit) throw new Error("response size");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function classify(status, detail, body) {
  if (status === 401 || status === 403) return "authorization";
  if (status === 429) return "rateLimit";
  if (status >= 400 && status < 500) {
    const code = detail?.code;
    if (["model_not_found", "model_unavailable", "invalid_model", "unsupported_model"].includes(code)) {
      return "modelUnavailable";
    }
    const param = detail?.param;
    if ((body.reasoning_effort || body.reasoning || body.output_config) &&
      (["unsupported_reasoning_effort", "reasoning_effort_not_supported"].includes(code) ||
        (["reasoning", "reasoning_effort", "reasoning.effort"].includes(param) &&
         ["unsupported_parameter", "unsupported_value", "invalid_value", "invalid_parameter"].includes(code)) ||
        (detail?.type === "invalid_request_error" && /(?:output_config\.effort|thinking\.type|reasoning_effort)/i.test(detail?.message ?? "")))) {
      return "reasoningUnsupported";
    }
  }
  return status === 404 ? "endpointNotFound" : "provider";
}

function retryAfter(reply) {
  const value = reply.headers?.get("retry-after");
  if (!value || !/^\d{1,8}$/.test(value)) return {};
  return { retryAfter: Math.min(Number(value), 600) };
}

export async function listProviderModels(config, stopping) {
  const timeout=AbortSignal.timeout(6000), signal=AbortSignal.any([stopping,timeout]);
  const endpoint=new URL(config.url.replace(/\/(?:chat\/completions|messages)$/,"/models"));
  const anthropic=config.apiFormat==="anthropic", ids=new Set(), pages=new Set();
  if(anthropic)endpoint.searchParams.set("limit","100");
  try {
    for(let page=0;page<10;page++){
      const response=await fetch(endpoint,{headers:providerHeaders(config),signal,redirect:"error"});
      if(!response.ok){
        await response.body?.cancel();
        return {...failure(classify(response.status,null,{})),status:response.status};
      }
      const data=await readJson(response,512*1024);
      const rows=data?.data??data?.models;
      if(!Array.isArray(rows))return failure("provider");
      for(const item of rows){
        const id=typeof item==="string"?item:item?.id??item?.model;
        if(typeof id==="string" && id.trim() && id.length<=256)ids.add(id.trim());
      }
      if(ids.size>=1000 || !anthropic || !data.has_more || page===9){
        return {ok:true,models:[...ids].slice(0,1000).sort(),truncated:ids.size>1000 || !!(anthropic&&data.has_more)};
      }
      if(typeof data.last_id!=="string"||!data.last_id||data.last_id.length>256||pages.has(data.last_id))return failure("provider");
      pages.add(data.last_id);endpoint.searchParams.set("after_id",data.last_id);
    }
  } catch {return failure(timeout.aborted?"timeout":stopping.aborted?"cancelled":"provider");}
}

export async function complete(config, body, signal, timeoutMs, discover = false, responseLimit = MAX_DRAFT_LENGTH) {
  const start = performance.now();
  const duration = () => Math.round(performance.now() - start);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const upstream = AbortSignal.any([signal, controller.signal]);
  const headers = providerHeaders(config);
  let status;
  try {
    if (upstream.aborted) return { ...failure("cancelled"), durationMs: duration() };
    const reply = await fetch(config.url, {
      method: "POST", headers, redirect: "error", signal: upstream, body: JSON.stringify(body),
    });
    status = reply.status;
    if (!reply.ok) {
      const error = await readJson(reply, 64 * 1024).catch(() => null);
      if (upstream.aborted) throw upstream.reason;
      return { ...failure(classify(status, error?.error, body)), status, durationMs: duration(),
        ...(status === 429 ? retryAfter(reply) : {}) };
    }
    const data = await readJson(reply, 512 * 1024).catch(() => null);
    if (upstream.aborted) throw upstream.reason;
    const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined;
    const anthropic = config.apiFormat === "anthropic";
    const text = anthropic && Array.isArray(data?.content)
      ? data.content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n")
      : choice?.message?.content;
    if ((anthropic && !["end_turn", "stop_sequence"].includes(data?.stop_reason)) ||
      ["length", "content_filter", "tool_calls", "function_call"].includes(choice?.finish_reason) ||
      typeof text !== "string" || !text.trim() || text.length > responseLimit) {
      return { ...failure("invalidResponse"), status, durationMs: duration() };
    }
    if (discover) {
      return { ok: true, status, durationMs: duration(),
        efforts: await discoverEfforts(config, AbortSignal.any([upstream, AbortSignal.timeout(4000)])) };
    }
    const usage = providerUsage(data?.usage, config);
    return { ok: true, text: normalizeText(text).trim(), model: config.model, status, durationMs: duration(),
      ...(usage ? { usage } : {}) };
  } catch {
    const error = signal.aborted ? "cancelled" : controller.signal.aborted ? "timeout" : "provider";
    return { ...failure(error), ...(status === undefined ? {} : { status }), durationMs: duration() };
  } finally {
    clearTimeout(timer);
  }
}
