import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite, writeQueue } from "./workspace.mjs";
import { normalizeText } from "../shared/settings.mjs";

const fail = (error) => ({ ok: false, error });
const string = (s, max) => typeof s === "string" && s.length <= max && s.trim().length > 0;
const fold = (s) => s.normalize("NFKC").toLowerCase();
const short = (s, n) => [...s].slice(0, n).join("");
const line = (s) => short(s.split("\n").find((part) => part.trim())?.trim() ?? "", 32);
const scopeDefault = "本机个人库";
const initial = () => ({ version: 1, entries: [], folders: [], chats: [], bookmarks: [] });
const id = (v) => string(v, 160);
const sourceOk = (s) => ["codex", "chatgpt", "host-web"].includes(s);

function validOrigin(origin) {
  return origin?.kind === "manual" || (origin?.kind === "chat" && sourceOk(origin.source) &&
    id(origin.chatId) && id(origin.messageId) && ["user", "assistant"].includes(origin.role));
}
function cleanItem(item) {
  if (!id(item?.itemKey) || !string(item.body, 65536) || !validOrigin(item.origin) ||
      (item.title != null && (typeof item.title !== "string" || item.title.length > 240))) return null;
  const body = normalizeText(item.body);
  const { kind, source, chatId, messageId, role } = item.origin;
  return { itemKey: item.itemKey, title: item.title?.trim() || line(body), body,
    origin: kind === "manual" ? { kind } : { kind, source, chatId, messageId, role,
      ...(Number.isSafeInteger(item.origin.offset) && item.origin.offset >= 0 ? {offset:item.origin.offset} : {}),
      ...(typeof item.origin.before==="string" && item.origin.before ? {before:item.origin.before.slice(-40)}:{}),
      ...(typeof item.origin.after==="string" && item.origin.after ? {after:item.origin.after.slice(0,40)}:{}) } };
}
const digestOf = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function readEntry(e) {
  return { ...e, tags:e.tags ?? [], pinned:e.pinned ?? false, revision:e.revision ?? 0,
    updatedAt:e.updatedAt ?? e.createdAt, ...(e.origin.kind==="chat"?{quote:e.quote ?? e.body}:{}) };
}
function receipt(s,entry) {
  s.receipts ??= [];
  if(s.receipts.some(r=>r.op===entry.operationId))return;
  const batch=s.entries.filter(e=>e.operationId===entry.operationId).sort((a,b)=>a.ordinal-b.ordinal);
  s.receipts.push({op:entry.operationId, hash:digestOf(batch.map(cleanItem)), ids:batch.map(e=>e.id)});
}
function changed(s) { s.libraryRevision=(s.libraryRevision ?? 0)+1; }
function tagsOf(tags) {
  if(!Array.isArray(tags)||tags.length>32||tags.some(t=>!string(t,64)))return null;
  return [...new Map(tags.map(t=>[fold(t.trim()),t.trim()])).values()];
}
function validStore(s) {
  return s?.version === 1 && Array.isArray(s.entries) && s.entries.every(e => id(e.id) && id(e.operationId) &&
    Number.isSafeInteger(e.ordinal) && Number.isFinite(e.createdAt) && cleanItem(e) &&
    (e.tags===undefined || tagsOf(e.tags)) && (e.quote===undefined || string(e.quote,65536))) &&
    (s.receipts===undefined || (Array.isArray(s.receipts) && s.receipts.every(r=>r && id(r.op) && /^[a-f0-9]{64}$/.test(r.hash) && Array.isArray(r.ids) && r.ids.every(id)))) &&
    Array.isArray(s.folders) && s.folders.every(f => id(f.id) && string(f.name, 120) && (f.parent === null || id(f.parent))) &&
    Array.isArray(s.chats) && s.chats.every(c => sourceOk(c.source) && id(c.chatId) && string(c.title, 240) && (c.folder === null || id(c.folder))) &&
    Array.isArray(s.bookmarks) && s.bookmarks.every(b => sourceOk(b.source) && id(b.chatId) && string(b.messageId, 2048) && string(b.caption, 240));
}
export function registerWorkbench(ctx, handle) {
  const queues = new Map();
  async function context() {
    const settings = ctx.readSettings ? await ctx.readSettings() : {};
    const scope = String(settings.promptLibraryScope || scopeDefault).trim() || scopeDefault;
    const digest = createHash("sha256").update(scope).digest("hex");
    return { scope, path: join(ctx.dataDir, "prompt-library-" + digest + ".json") };
  }
  async function read(path) {
    try {
      const value = JSON.parse(await readFile(path, "utf8"));
      if (!validStore(value)) throw Error("configError");
      return value;
    } catch (error) {
      if (error.code === "ENOENT") return initial();
      throw Error("configError");
    }
  }
  function method(name, write, fn) {
    handle(name, async input => {
      const { scope, path } = await context();
      if ((write || input.scope !== undefined) && input.scope !== scope) return fail("scopeChanged");
      const op = async () => {
        const s = await read(path);
        const result = fn(s, input);
        if (result.ok && write) {
          if (Buffer.byteLength(JSON.stringify(s)) > 32 * 1024 * 1024) return fail("libraryFull");
          await atomicWrite(path, ctx.dataDir, s);
        }
        return { ...result, scope };
      };
      if (!write) return op();
      if (!queues.has(path)) queues.set(path, writeQueue());
      return queues.get(path)(op);
    });
  }
  method("savePromptEntries", true, (s, { operationId, items }) => {
    if (!id(operationId) || !Array.isArray(items) || !items.length || items.length > 100) return fail("invalidEntries");
    const clean = items.map(cleanItem);
    if (clean.includes(null) || new Set(clean.map(e => e.itemKey)).size !== clean.length ||
        Buffer.byteLength(JSON.stringify(clean)) > 700 * 1024) return fail("invalidEntries");
    const saved=s.receipts?.find(r=>r.op===operationId);
    if(saved)return saved.hash===digestOf(clean)?{ok:true,ids:saved.ids}:fail("conflict");
    const previous = s.entries.filter(e => e.operationId === operationId);
    if (previous.length) {
      if (JSON.stringify(previous.map(cleanItem)) !== JSON.stringify(clean)) return fail("conflict");
      return { ok: true, ids: previous.map(e => e.id) };
    }
    const createdAt = Date.now();
    const batch = clean.map((item, ordinal) => ({ ...item, id: randomUUID(), operationId, ordinal, createdAt }));
    s.entries.push(...batch);changed(s);
    return { ok: true, ids: batch.map(e => e.id) };
  });
  method("editPromptEntry",true,(s,input)=>{
    const e=s.entries.find(item=>item.id===input.id);
    if(!e)return fail("missing");
    if(input.expectedRevision!==(e.revision??0))return fail("conflict");
    const tags=tagsOf(input.tags);
    if(!tags || !string(input.body,65536) || typeof input.title!=="string" || input.title.length>240 ||
       typeof input.pinned!=="boolean")return fail("invalidEntries");
    receipt(s,e);
    if(e.origin.kind==="chat")e.quote??=e.body;
    Object.assign(e,{title:input.title.trim()||line(input.body),body:normalizeText(input.body),tags,
      pinned:input.pinned,revision:(e.revision??0)+1,updatedAt:Date.now()});
    changed(s);return {ok:true,entry:readEntry(e)};
  });
  method("deletePromptEntry",true,(s,{id,expectedRevision})=>{
    const e=s.entries.find(item=>item.id===id);
    if(!e)return {ok:true};
    if(expectedRevision!==(e.revision??0))return fail("conflict");
    receipt(s,e);s.entries=s.entries.filter(item=>item!==e);changed(s);return {ok:true};
  });
  method("usePromptEntry",true,(s,{id})=>{
    const e=s.entries.find(item=>item.id===id);
    if(!e)return fail("missing");
    e.lastUsedAt=Date.now();changed(s);return {ok:true};
  });
  method("searchPromptEntries", false, (s, { query = "", tag="", cursor }) => {
    if (typeof query !== "string" || query.length > 1000) return fail("invalidQuery");
    const term = fold(query.trim());
    if(typeof tag!=="string"||tag.length>64)return fail("invalidQuery");
    const terms=term.split(/\s+/u).filter(Boolean), selectedTag=fold(tag.trim());
    const prefix=[s.libraryRevision??0,digestOf([term,selectedTag]).slice(0,20),""].join(".");
    if(cursor && (typeof cursor!=="string" || !cursor.startsWith(prefix)))return fail("conflict");
    const matches = [], allTags=new Map();
    for (const e of s.entries) {
      const title=fold(e.title),body=fold(e.body),tags=e.tags??[];
      for(const t of tags)allTags.set(fold(t),t);
      const labels=tags.map(fold);
      if(selectedTag && !labels.includes(selectedTag))continue;
      const inLabel=t=>title.includes(t)||labels.some(label=>label.includes(t));
      if(!terms.every(t=>inLabel(t)||body.includes(t)))continue;
      const rank=!term || title===term ? 0 : terms.every(inLabel)?1:2;
      const lines = e.body.split("\n");
      const hitLine = term && lines.find(v => terms.some(t=>fold(v).includes(t)));
      const excerpt = hitLine || e.body;
      const start = hitLine ? Math.max(0, fold(hitLine).indexOf(terms.find(t=>fold(hitLine).includes(t))) - 30) : 0;
      matches.push({ id: e.id, title: e.title, kind: e.origin.kind, snippet: (start ? "…" : "") + short(excerpt.slice(start), 100),
        rank,tags,pinned:!!e.pinned,lastUsedAt:e.lastUsedAt??0,updatedAt:e.updatedAt??e.createdAt,op:e.operationId,ordinal:e.ordinal });
    }
    matches.sort((a,b) => a.rank-b.rank || Number(b.pinned)-Number(a.pinned) || b.lastUsedAt-a.lastUsedAt || b.updatedAt-a.updatedAt || a.op.localeCompare(b.op) || a.ordinal-b.ordinal);
    const index = cursor ? matches.findIndex(e => e.id === cursor.slice(prefix.length)) : -1;
    if (cursor && index < 0) return fail("conflict");
    const rows = matches.slice(index+1, index+41);
    return { ok: true, rows,tags:[...allTags.values()].sort(),total: matches.length, next:index+1+rows.length<matches.length?prefix+rows.at(-1).id:null };
  });
  method("getPromptEntry", false, (s, input) => {
    const entry = s.entries.find(e => e.id === input.id);
    return entry ? { ok: true, entry:readEntry(entry) } : fail("missing");
  });
  method("getLocalWorkbench", false, s => ({ ok: true, bookmarks: s.bookmarks }));
  method("setMessageBookmark", true, (s, { source, chatId, messageId, caption, saved }) => {
    if (!sourceOk(source) || !id(chatId) || !string(messageId, 2048) || !string(caption, 240) || typeof saved !== "boolean") return fail("invalidChat");
    s.bookmarks = s.bookmarks.filter(b => b.source !== source || b.chatId !== chatId || b.messageId !== messageId);
    if (saved) s.bookmarks.push({source, chatId, messageId, caption});
    return { ok: true };
  });
}
