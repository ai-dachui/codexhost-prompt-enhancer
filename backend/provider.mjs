import { MAX_DRAFT_LENGTH, normalizeText } from "../shared/settings.mjs";
import { failure } from "../shared/templates.mjs";

const STANDARD = ["low", "medium", "high"];
const GPT5 = ["minimal", ...STANDARD];
const GPT51 = ["none", ...STANDARD];
const GPT52 = [...GPT51, "xhigh"];
const MODEL_EFFORTS = new Map([
  ...["o3", "o4-mini"].map((id) => [id, STANDARD]),
  ...["gpt-5", "gpt-5-mini", "gpt-5-nano"].map((id) => [id, GPT5]),
  ...["gpt-5.1", "gpt-5.1-2025-11-13"].map((id) => [id, GPT51]),
  ...["gpt-5.2", "gpt-5.2-2025-12-11"].map((id) => [id, GPT52]),
]);
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const METADATA_URL = "https://openrouter.ai/api/v1/models";

function knownEfforts(config) {
  if (config.url === OPENAI_URL) return MODEL_EFFORTS.get(config.model) ?? [];
  if (config.url === OPENROUTER_URL && config.model.startsWith("openai/")) {
    return MODEL_EFFORTS.get(config.model.slice("openai/".length)) ?? [];
  }
  return [];
}

export function createBody(config, messages, reasoningEffort = config.reasoningEffort) {
  const body = { model: config.model, stream: false, messages };
  if (!reasoningEffort || !knownEfforts(config).includes(reasoningEffort)) return body;
  if (config.url === OPENAI_URL) return { ...body, reasoning_effort: reasoningEffort };
  return { ...body, reasoning: { effort: reasoningEffort }, provider: { require_parameters: true } };
}

export function effectiveEffort(config) {
  const { capability, reasoningEffort } = config;
  return capability && capability.url === config.url && capability.model === config.model &&
    capability.revision === config.revision && !capability.invalid &&
    capability.efforts.includes(reasoningEffort) ? reasoningEffort : "";
}

export async function discoverEfforts(config, signal) {
  const efforts = knownEfforts(config);
  if (!efforts.length || config.url === OPENAI_URL) return efforts;
  try {
    const reply = await fetch(METADATA_URL, { redirect: "error", signal });
    if (!reply.ok) {
      await reply.body?.cancel();
      return [];
    }
    const data = await readJson(reply, 8 * 1024 * 1024);
    const model = Array.isArray(data?.data) && data.data.find((item) => item.id === config.model);
    return Array.isArray(model?.supported_parameters) &&
      model.supported_parameters.some((param) => param === "reasoning" || param === "reasoning_effort") ? efforts : [];
  } catch {
    return [];
  }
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
    if ((body.reasoning_effort || body.reasoning) &&
      (["unsupported_reasoning_effort", "reasoning_effort_not_supported"].includes(code) ||
        (["reasoning", "reasoning_effort", "reasoning.effort"].includes(param) &&
         ["unsupported_parameter", "unsupported_value", "invalid_value", "invalid_parameter"].includes(code)))) {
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

export async function complete(config, body, signal, timeoutMs, discover = false) {
  const start = performance.now();
  const duration = () => Math.round(performance.now() - start);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const upstream = AbortSignal.any([signal, controller.signal]);
  const headers = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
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
    const text = choice?.message?.content;
    if (["length", "content_filter", "tool_calls", "function_call"].includes(choice?.finish_reason) ||
      typeof text !== "string" || !text.trim() || text.length > MAX_DRAFT_LENGTH) {
      return { ...failure("invalidResponse"), status, durationMs: duration() };
    }
    if (discover) {
      return { ok: true, status, durationMs: duration(), efforts: await discoverEfforts(config, upstream) };
    }
    return { ok: true, text: normalizeText(text).trim(), model: config.model, status, durationMs: duration() };
  } catch {
    const error = signal.aborted ? "cancelled" : controller.signal.aborted ? "timeout" : "provider";
    return { ...failure(error), ...(status === undefined ? {} : { status }), durationMs: duration() };
  } finally {
    clearTimeout(timer);
  }
}
