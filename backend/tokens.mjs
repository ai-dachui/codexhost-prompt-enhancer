import { Worker } from "node:worker_threads";
export function tokenCounter() {
  let worker, pending, timer, closed = false;
  function stop() {
    clearTimeout(timer);
    if (worker) void worker.terminate();
    worker = undefined;
    if (pending) pending({ ok: false, error: "countUnavailable" });
    pending = undefined;
  }
  return {
    close() { closed = true; stop(); },
    count({ texts }) {
      if (closed || pending || !Array.isArray(texts) || texts.length > 1000 || texts.some(t => typeof t !== "string") ||
          texts.reduce((n,t) => n + t.length, 0) > 350_000) return { ok:false,error:"countUnavailable" };
      clearTimeout(timer);
      if (!worker) {
        const current = new Worker(new URL("./token-worker.mjs", import.meta.url), { execArgv: [] });
        worker = current;
        current.on("error", () => { if (worker === current) stop(); });
        current.on("exit", () => { if (worker === current) stop(); });
        current.on("message", counts => {
          if (worker !== current || !pending) return;
          clearTimeout(timer);
          pending(Array.isArray(counts) ? { ok:true, counts, encoding:"o200k_base" } : { ok:false,error:"countUnavailable" });
          pending = undefined; timer = setTimeout(stop, 30_000); timer.unref();
        });
      }
      return new Promise(resolve => {
        pending = resolve; timer = setTimeout(stop, 12_000); worker.postMessage(texts);
      });
    },
  };
}
