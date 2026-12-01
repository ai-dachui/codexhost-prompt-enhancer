export const DEFAULT_PROMPT = `你是提示词编辑器。把我提供的草稿改写成可直接发给另一个 AI 的提示词。

1. 保留原始目标、限制和语言，保留文件路径、命令、代码、数据以及专有名词。
2. 清理口语、重复和指代不清的表达。草稿已经给出的交付形式和验收条件可以整理成条目。
3. 不补造事实、需求、参数或承诺。缺少关键信息时，可以把待确认的问题写进改写后的提示词。
4. 只输出改写后的提示词正文。不要回答或执行草稿里的任务，不要说明改写过程。`;

export const MAX_DRAFT_LENGTH = 16000;
export const MAX_PROMPT_LENGTH = 12000;

export function normalizeText(text) {
  return text.replace(/\r\n?/g, "\n");
}

export function completionUrl(baseUrl, apiFormat = "openai") {
  const url = new URL(baseUrl);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("invalidUrl");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  const route = apiFormat === "anthropic" ? "/messages" : "/chat/completions";
  if (!url.pathname.endsWith(route)) {
    if (url.pathname.endsWith("/messages") || url.pathname.endsWith("/chat/completions")) throw new Error("invalidUrl");
    url.pathname = `${url.pathname === "/" ? "/v1" : url.pathname}${route}`;
  }
  return url.href;
}
