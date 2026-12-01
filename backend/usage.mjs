const token = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const amount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function validRates(rates) {
  return rates && [rates.input, rates.output].every((value) => amount(value) !== null && value <= 1_000_000);
}

export function providerUsage(usage, config) {
  if (!usage || typeof usage !== "object") return undefined;
  const anthropic = config.apiFormat === "anthropic";
  let input = token(anthropic ? usage.input_tokens : usage.prompt_tokens);
  const output = token(anthropic ? usage.output_tokens : usage.completion_tokens);
  if (anthropic && input !== null) {
    input += (token(usage.cache_creation_input_tokens) ?? 0) + (token(usage.cache_read_input_tokens) ?? 0);
  }
  const total = token(usage.total_tokens) ?? (input !== null && output !== null ? input + output : null);
  const reported = amount(usage.cost);
  const currency = typeof usage.currency === "string" && /^[A-Z]{3}$/.test(usage.currency)
    ? usage.currency : new URL(config.url).hostname === "openrouter.ai" ? "USD" : null;
  const upstream = amount(usage.cost_details?.upstream_inference_cost);
  const cost = reported === null ? null : { amount: reported, currency, source: "provider",
    ...(usage.is_byok === true && upstream !== null ? { upstream } : {}) };
  return { input, output, total, cost };
}

export function pricedUsage(usage, rates) {
  if (!usage || usage.cost || usage.input === null || usage.output === null || !validRates(rates)) return usage;
  return { ...usage, cost: {
    amount: (usage.input * rates.input + usage.output * rates.output) / 1_000_000,
    currency: "USD",
    source: "estimate",
  } };
}
