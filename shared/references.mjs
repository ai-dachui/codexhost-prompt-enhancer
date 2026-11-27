const ATOMIC = '[agent-mention-path], [text-link-href], [data-composer-chip], [data-node-view-wrapper], [contenteditable="false"], a, img, video, svg, pre, code, ul, ol, blockquote, table, hr';
const LITERALS = /\[\$[^\]\n]+\]\((?:<[^<>\n]+>|[^\s()]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\)|\[[^\]\n]+\]\((?:https?:\/\/)(?:[^()\s<>]|\([^()\s<>]*\))+\)|(?:https?:\/\/|www\.)[^\s<>"。，；！？、]+|(?:^|(?<=\s))[$/][\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu;
const TOKEN = /⟦CH_REF_\d+⟧/gu;

function mask(text) {
  const tokens = [];
  const masked = text.replace(LITERALS, (match) => {
    const value = match;
    const marker = `⟦CH_REF_${tokens.length + 1}⟧`;
    tokens.push({ marker, value });
    return marker;
  });
  return { masked, tokens };
}

function decode(text, tokens) {
  const actual = Array.from(text.matchAll(TOKEN), (match) => match[0]);
  if (actual.length !== tokens.length || actual.some((value, index) => value !== tokens[index].marker)) return null;
  return text.replace(TOKEN, (_marker) => tokens.shift().value);
}

function outerAtoms(editor) {
  return Array.from(editor.querySelectorAll(ATOMIC)).filter((node) => !node.parentElement.closest(ATOMIC));
}

function atomIdentity(node) {
  return JSON.stringify([node.textContent, node.getAttribute("href"), node.getAttribute("text-link-href"),
    node.getAttribute("agent-mention-path"), node.getAttribute("data-composer-chip"), node.getAttribute("src")]);
}

export function readReferencePlan(editor, draft, locale) {
  const chinese = /^zh/i.test(locale);
  const nodes = outerAtoms(editor);
  const locks = nodes.map((node) => ({ node, identity: atomIdentity(node) }));
  if (nodes.length === 0) {
    const masked = mask(draft);
    const note = chinese
      ? "改写下面的草稿。把所有 ⟦CH_REF_数字⟧ 保留原样、原顺序、各出现一次，输出改写正文。"
      : "Rewrite the draft below. Keep every ⟦CH_REF_number⟧ unchanged, in order and exactly once. Return the rewritten draft.";
    return {
      kind: "plain", locks, segments: [],
      request: masked.tokens.length ? `${note}\n\n${masked.masked}` : draft,
      decode: (output) => decode(output, [...masked.tokens]),
    };
  }

  const segments = [];
  const context = [];
  const doc = editor.ownerDocument;
  const walker = doc.createTreeWalker(editor, 5, {
    acceptNode(node) {
      if (node.nodeType === 1) return nodes.includes(node) ? 1 : 3;
      return node.parentElement?.closest(ATOMIC) ? 2 : 1;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) {
      const label = node.getAttribute("agent-mention-display-name") || node.textContent?.trim() || node.getAttribute("href") || node.tagName;
      context.push({ reference: label.slice(0, 200) });
      continue;
    }
    const raw = node.data;
    const text = raw.trim();
    if (!text) continue;
    const { masked, tokens } = mask(text);
    if (!masked.replace(TOKEN, "").trim() || /[\r\n]/u.test(raw) || segments.length >= 24) {
      context.push({ reference: masked });
      continue;
    }
    const start = raw.indexOf(text);
    segments.push({ node, raw, start, end: start + text.length, tokens });
    context.push({ edit: segments.length, text: masked });
  }

  const note = chinese
    ? '请按增强要求一起理解下面的草稿片段，只改写带 edit 编号的文字。reference 项保留在原位置，供理解上下文。每段输出单行，保留段内所有 ⟦CH_REF_数字⟧ 的原样及顺序。只返回 JSON 字符串数组，例如 ["第一段改写", "第二段改写"]，按 edit 编号顺序，每段恰好一项。'
    : 'Read the draft segments together. Rewrite only the text with an edit index. Reference items stay in place. Keep each edited segment on one line and preserve every ⟦CH_REF_number⟧ token in order. Return only a JSON array of strings in edit-index order, exactly one string per segment.';
  return {
    kind: "rich", locks, segments, request: `${note}\n\n${JSON.stringify(context)}`,
    decode(output) {
      let strings;
      try { strings = JSON.parse(output.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu, "$1")); }
      catch { return null; }
      if (!Array.isArray(strings) || strings.length !== segments.length) return null;
      const changes = segments.map((segment, i) => {
        const text = strings[i];
        if (typeof text !== "string" || !text.trim() || /[\r\n]/u.test(text)) return null;
        const value = decode(text.trim(), [...segment.tokens]);
        return value === null ? null : { ...segment, replacement: value };
      });
      if (changes.some((change) => !change)) return null;
      return changes.filter((change) => change.raw.slice(change.start, change.end) !== change.replacement);
    },
  };
}

export function referencesIntact(editor, locks) {
  const current = outerAtoms(editor);
  return current.length === locks.length && locks.every(({ node, identity }, i) =>
    node === current[i] && atomIdentity(node) === identity);
}
