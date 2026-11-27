import { userContent, validateEvidence } from "./context.mjs";
import { DEFAULT_PROMPT, MAX_DRAFT_LENGTH, MAX_PROMPT_LENGTH, normalizeText } from "./settings.mjs";

export const MAX_USER_LENGTH = 8000;
export const MAX_NAME_LENGTH = 80;
const DEFAULT_USER = "{{history}}{{draft}}";
const variable = /(?<!\{)\{\{([^{}]*)\}\}(?!\})/g;
const reserved = /⟦\/?CH_(?:EVIDENCE|LINK|REF|SKILL)[^⟧]*⟧/i;

export const BUILTIN_TEMPLATES = [
  { id: "light", name: "轻改", en: "Light edit", system: DEFAULT_PROMPT, user: DEFAULT_USER },
  { id: "structured", name: "结构化表达", en: "Structured writing", system: `${DEFAULT_PROMPT}\n\n当草稿已经包含多个要求时，可把已有内容分成目标、约束与交付；只使用适合当前草稿的分组。简短清楚的草稿可以直接保留。`, user: DEFAULT_USER },
  { id: "daily", name: "日常沟通", en: "Everyday communication", system: `${DEFAULT_PROMPT}\n\n保留说话人的语气、对象和承诺边界，理清先说什么再说什么。除非稿中已要求，不自行补称呼、理由、时间和后续承诺。`, user: DEFAULT_USER },
  { id: "development", name: "开发任务", en: "Development tasks", system: `${DEFAULT_PROMPT}\n\n优先保留已有复现步骤、观察结果、环境、路径和允许改动的范围。只有草稿已有明确验收条件时才整理为检查项；不要自行提出实现方案。`, user: DEFAULT_USER },
];

export const BUILTIN_SAMPLES = [
  { id: "daily-reply", group: "daily", title: "回复交付时间", en: "Reply about delivery", draft: "帮我写一条回复，告诉对方周四前可以给草稿，正式版时间还没确定，语气自然一点。" },
  { id: "daily-summary", group: "daily", title: "压缩群公告", en: "Shorten a team notice", draft: "把下面内容整理成群公告，最多三句话：试读群将在周六关闭，想留反馈的人周五下班前发到群里，不用提醒大家加好友。" },
  { id: "dev-csv", group: "development", title: "排查空 CSV", en: "Investigate an empty CSV", draft: "查一下 src/export.mjs，为什么选择两条以后导出的 CSV 只有标题。先复现并列出证据，别改代码。" },
  { id: "dev-docs", group: "development", title: "修改安装文档", en: "Update installation docs", draft: "只改 docs/install.md，把示例端口换成 4401，保留 https://example.com/install，最后列一下验证结果。" },
];

export const FIXTURE_HISTORY = {
  "sample-history": [
    { role: "user", text: "合成示例：CSV 导出功能只在选中两行时出现异常。" },
    { role: "assistant", text: "合成示例：单行和全部导出的检查已通过。" },
  ],
};

export const failure = (error) => ({ ok: false, error });
export const acceptsHistory = (template) => template.user.includes("{{history}}");
export const validDraft = (text) => typeof text === "string" && Boolean(text.trim()) && text.length <= MAX_DRAFT_LENGTH;
export const validName = (text) => typeof text === "string" && Boolean(text.trim()) && text.length <= MAX_NAME_LENGTH;
export const validId = (id) => typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(id);

export function validateTemplate(fields) {
  const { system, user } = fields ?? {};
  if (typeof system !== "string" || !system.trim() || system.length > MAX_PROMPT_LENGTH) return failure("invalidPrompt");
  if (typeof user !== "string" || user.length > MAX_USER_LENGTH || reserved.test(system) || reserved.test(user) ||
      Array.from(system.matchAll(variable), (match) => match[1]).some((key) => key !== "draft" && key !== "history")) {
    return failure("invalidTemplate");
  }
  const keys = Array.from(user.matchAll(variable), (match) => match[1]);
  if (keys.filter((key) => key === "draft").length !== 1 || keys.filter((key) => key === "history").length > 1 ||
      keys.some((key) => key !== "draft" && key !== "history") || /\{\{|\}\}/.test(user.replace(variable, ""))) {
    return failure("invalidTemplate");
  }
  return { ok: true, system: normalizeText(system), user: normalizeText(user) };
}

export function legacyTemplate(prompt) {
  return { id: "legacy", name: "旧版增强模板", en: "Previous enhancement prompt", system: prompt, user: DEFAULT_USER };
}

export function renderMessages(template, draft, evidence) {
  if (!validDraft(draft)) return failure("invalidDraft");
  const checked = validateEvidence(evidence);
  if (!checked.ok) return failure("invalidContext");
  const history = acceptsHistory(template) ? checked.evidence : null;
  const rendered = template.user.replace(variable, (_, key) => key === "draft" ? draft : userContent("", history));
  if (new TextEncoder().encode(template.system + rendered).byteLength > 128 * 1024) return failure("requestTooLarge");
  return {
    ok: true,
    usedHistory: Boolean(history?.length),
    messages: [{ role: "system", content: template.system }, { role: "user", content: rendered }],
  };
}

export function resolveTemplate(space, ref = { kind: "default" }, allowEditing = false) {
  if (ref?.kind === "editing" && allowEditing) {
    const checked = validateTemplate(ref);
    return checked.ok ? { ok: true, template: { id: "editing", system: checked.system, user: checked.user } } : checked;
  }
  if (ref?.kind !== "default" && ref?.kind !== "saved") return failure("invalidTemplate");
  const id = ref.kind === "default" ? space.defaultTemplateId : ref.id;
  const template = space.templates.find((item) => item.id === id);
  return template ? { ok: true, template } : failure("templateMissing");
}
