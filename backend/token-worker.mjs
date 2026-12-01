import { parentPort } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { Tiktoken } from "./token-codec.mjs";
import ranks from "./token-ranks.mjs";
const encoder = new Tiktoken(JSON.parse(gunzipSync(Buffer.from(ranks, "base64")).toString("utf8")));
parentPort.on("message", texts => {
  try { parentPort.postMessage(texts.map(text => encoder.encode(text, [], []).length)); }
  catch { parentPort.postMessage(null); }
});
