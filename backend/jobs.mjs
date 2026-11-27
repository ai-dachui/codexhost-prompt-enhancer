import { randomUUID } from "node:crypto";
import { failure } from "../shared/templates.mjs";

const MAX_UPSTREAM = 4;
const MAX_JOBS = 64;
const STOP_BATCH_ON = new Set(["authorization", "modelUnavailable", "reasoningUnsupported", "rateLimit"]);

export function createJobs({ retentionMs = 120000, batchMs = 360000 } = {}) {
  const jobs = new Map();
  const runs = new Map();
  const waiting = new Set();
  let active = 0;
  let batchId;
  let closed = false;

  function withPermit(signal, task) {
    if (signal.aborted) return Promise.resolve(failure("cancelled"));
    return new Promise((resolve, reject) => {
      function cancelled() {
        waiting.delete(start);
        resolve(failure("cancelled"));
      }
      function start() {
        signal.removeEventListener("abort", cancelled);
        active += 1;
        Promise.resolve().then(() => signal.aborted ? failure("cancelled") : task()).then(resolve, reject).finally(() => {
          active -= 1;
          const next = waiting.values().next().value;
          if (next) {
            waiting.delete(next);
            next();
          }
        });
      }
      if (active < MAX_UPSTREAM) start();
      else {
        waiting.add(start);
        signal.addEventListener("abort", cancelled, { once: true });
      }
    });
  }

  function forget(job) {
    jobs.delete(job.id);
    if (job.runKey) runs.delete(job.runKey);
    clearTimeout(job.expiry);
    clearTimeout(job.deadline);
    if (batchId === job.id) batchId = undefined;
    job.controller.abort();
  }

  function finish(job, state, reason) {
    if (job.state !== "running") return;
    job.state = state;
    job.reason = reason;
    clearTimeout(job.deadline);
    if (batchId === job.id) batchId = undefined;
    job.expiry = setTimeout(() => forget(job), retentionMs);
    job.expiry.unref();
  }

  function interrupt(job, reason, state = "cancelled") {
    if (job.state !== "running") return;
    job.controller.abort();
    if (job.items) {
      const completed = job.records.length;
      for (const item of job.items.slice(completed)) {
        job.records.push({ ...item, state: state === "cancelled" ? "cancelled" : "skipped", error: reason,
          ...(item.index === job.currentIndex ? { durationMs: Math.round(performance.now() - job.itemStarted) } : {}) });
      }
    }
    job.result = failure(reason);
    finish(job, state, reason);
  }

  function runKey(kind, runId) {
    return typeof runId === "string" && runId.length <= 128 && runId.length ? `${kind}:${runId}` : null;
  }

  function existing(kind, runId) {
    const job = runs.get(runKey(kind, runId));
    return job ? { ok: true, id: job.id, ...(job.items ? { total: job.items.length } : {}) } : null;
  }

  function start(kind, runId, work, items) {
    if (closed) return failure("expired");
    const registered = existing(kind, runId);
    if (registered) return registered;
    if (jobs.size >= MAX_JOBS || (items && batchId)) return failure("busy");
    const id = randomUUID();
    const key = runKey(kind, runId);
    const job = { id, runKey: key, kind, controller: new AbortController(), state: "running", items, records: [] };
    jobs.set(id, job);
    if (key) runs.set(key, job);
    const signal = job.controller.signal;
    const request = (task) => withPermit(signal, task);
    if (items) {
      batchId = id;
      job.deadline = setTimeout(() => interrupt(job, "batchTimeout", "failed"), batchMs);
      job.deadline.unref();
    }
    void Promise.resolve().then(async () => {
      if (signal.aborted) return;
      if (items) {
        for (const item of items) {
          const result = await request(() => {
            job.currentIndex = item.index;
            job.itemStarted = performance.now();
            return work(item.index, signal);
          });
          job.currentIndex = undefined;
          if (signal.aborted) return;
          const { text, error, durationMs, status, retryAfter } = result;
          job.records.push({ ...item, state: result.ok ? "done" : "failed",
            ...(result.ok ? { text } : { error }), ...(durationMs === undefined ? {} : { durationMs }),
            ...(status === undefined ? {} : { status }), ...(retryAfter === undefined ? {} : { retryAfter }) });
          if (!result.ok && STOP_BATCH_ON.has(error)) {
            interrupt(job, error, "failed");
            return;
          }
        }
        finish(job, "done");
        return;
      }
      const result = await work(request, signal);
      if (signal.aborted) return;
      job.result = result;
      finish(job, result.ok ? "done" : "failed", result.error);
    }).catch(() => {
      if (!signal.aborted) interrupt(job, "provider", "failed");
    });
    return { ok: true, id, ...(items ? { total: items.length } : {}) };
  }

  function poll({ id, cursor } = {}, legacy = false) {
    const job = jobs.get(id);
    if (!job) return failure("expired");
    if (legacy) return job.state === "running" ? { ok: true, state: "running" } :
      { ok: true, state: "done", result: job.result };
    const status = { ok: true, state: job.state, ...(job.reason ? { reason: job.reason } : {}) };
    if (!job.items) return job.result ? { ...status, result: job.result } : status;
    const start = Number.isInteger(cursor) && cursor >= 0 ? Math.min(cursor, job.records.length) : 0;
    const records = job.records.slice(start, start + 2);
    const nextCursor = start + records.length;
    const processed = job.records.filter((item) => item.state === "done" || item.state === "failed").length;
    return { ...status, records, nextCursor, hasMore: nextCursor < job.records.length, total: job.items.length,
      processed, remaining: job.items.length - processed };
  }

  function cancel({ id } = {}) {
    const job = jobs.get(id);
    if (job) interrupt(job, "cancelled");
    return { ok: true };
  }

  function release({ id } = {}) {
    const job = jobs.get(id);
    if (job) forget(job);
    return { ok: true };
  }

  return { start, existing, poll, cancel, release, close() {
    closed = true;
    for (const job of jobs.values()) forget(job);
  } };
}
