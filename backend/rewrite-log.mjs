import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeText } from "../shared/settings.mjs";
import { validDraft } from "../shared/templates.mjs";
import { atomicWrite, writeQueue } from "./workspace.mjs";

const LIMIT = 100;

export function createRewriteLog(directory) {
  const file = join(directory, "workbench-rewrites.json");
  const queue = writeQueue();

  async function read() {
    try {
      const rows = JSON.parse(await readFile(file, "utf8"));
      if (!Array.isArray(rows)) throw new Error("Invalid rewrite log");
      return rows.slice(-LIMIT);
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  function update(id, change) {
    return queue(async () => {
      const rows = await read();
      const row = rows.find((item) => item.id === id);
      if (!row || !change(row)) return false;
      await atomicWrite(file, directory, rows);
      return true;
    });
  }

  return {
    append(record, signal) {
      return queue(async () => {
        const rows = await read();
        if (signal.aborted) return undefined;
        const id = randomUUID();
        rows.push({ id, at: Date.now(), ...record });
        await atomicWrite(file, directory, rows.slice(-LIMIT));
        return id;
      });
    },
    clear() {
      return queue(() => atomicWrite(file, directory, []));
    },
    async list() {
      return (await read()).reverse().map(({ before, after, ...summary }) => ({
        ...summary, excerpt: before.trim().replace(/\s+/g, " ").slice(0, 84),
      }));
    },
    async get(id) {
      return (await read()).find((row) => row.id === id);
    },
    applied(id, before, after) {
      return update(id, (row) => {
        row.applied = true;
        if (validDraft(before) && validDraft(after)) {
          row.before = normalizeText(before);
          row.after = normalizeText(after);
        }
        return true;
      });
    },
  };
}
