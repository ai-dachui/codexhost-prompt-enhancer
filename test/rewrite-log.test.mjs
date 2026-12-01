import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRewriteLog } from "../backend/rewrite-log.mjs";
import { pricedUsage, providerUsage } from "../backend/usage.mjs";

test("concurrent log inserts retain exactly the 100 latest complete records", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pe-rewrite-log-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = createRewriteLog(directory);
  const signal = new AbortController().signal;
  const ids = await Promise.all(Array.from({ length: 102 }, (_, index) => log.append({
    source: "trial", templateName: "轻改", model: "sample", before: "草稿 " + index,
    after: "改写 " + index, durationMs: 12, usage: null,
  }, signal)));
  const visible = await log.list();
  assert.equal(visible.length, 100);
  assert.equal(visible[0].id, ids.at(-1));
  assert.equal(visible.at(-1).id, ids[2]);
  assert.equal(await log.get(ids[1]), undefined);
  const disk = JSON.parse(await readFile(join(directory, "workbench-rewrites.json"), "utf8"));
  assert.equal(disk.length, 100);
  assert.equal(disk.at(-1).after, "改写 101");
  const cancelled = new AbortController();
  cancelled.abort();
  assert.equal(await log.append(disk[0], cancelled.signal), undefined);
});

test("provider costs, missing usage and prices are distinguished", () => {
  const claude = { apiFormat: "anthropic", url: "https://api.anthropic.com/v1/messages" };
  const usage = providerUsage({ input_tokens: 10, cache_read_input_tokens: 30,
    cache_creation_input_tokens: 5, output_tokens: 6 }, claude);
  assert.deepEqual(usage, { input: 45, output: 6, total: 51, cost: null });
  assert.deepEqual(pricedUsage(usage, { input: 1, output: 5 }).cost,
    { amount: 0.000075, currency: "USD", source: "estimate" });
  assert.equal(providerUsage(undefined, claude), undefined);
  const router = { apiFormat: "openai", url: "https://openrouter.ai/api/v1/chat/completions" };
  const reported = providerUsage({ prompt_tokens: 50, completion_tokens: 10, cost: 0, is_byok: true,
    cost_details: { upstream_inference_cost: 0.001 } }, router);
  assert.deepEqual(reported.cost, { amount: 0, currency: "USD", source: "provider", upstream: 0.001 });
  assert.equal(pricedUsage(reported, { input: 1, output: 5 }), reported);
});
