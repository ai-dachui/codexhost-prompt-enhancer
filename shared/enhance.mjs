const POLL_MS = 400;

function pause(signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, POLL_MS);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

export async function runJob(api, method, params, signal, options = {}) {
  const { onStart, onPoll, legacy = false } = options;
  if (signal.aborted) return { ok: false, error: "cancelled" };
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const runId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const started = await api.backend.invoke(method, { ...params, runId });
  if (!started?.ok) return signal.aborted ? { ok: false, error: "cancelled" } : started;
  const { id } = started;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      void api.backend.invoke(legacy ? "releaseEnhance" : "releaseJob", { id }).catch(() => {});
    } catch { /* The Host may have disposed this generation. */ }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    if (!signal.aborted) onStart?.(started);
    let cursor = 0;
    while (!signal.aborted) {
      const progress = await api.backend.invoke(legacy ? "pollEnhance" : "pollJob", legacy ? { id } : { id, cursor });
      if (signal.aborted) break;
      if (!progress?.ok) return progress;
      onPoll?.(progress);
      cursor = progress.nextCursor ?? 0;
      if (progress.hasMore) continue;
      if (progress.state !== "running") return progress.result ?? progress;
      await pause(signal);
    }
    return { ok: false, error: "cancelled" };
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

export function requestEnhancement(api, text, signal, evidence, template, previewDigest) {
  const params = { text, ...(evidence?.length ? { evidence } : {}), ...(template ? { template } : {}),
    ...(previewDigest ? { previewDigest } : {}) };
  return runJob(api, "startEnhance", params, signal, { legacy: template === undefined });
}
