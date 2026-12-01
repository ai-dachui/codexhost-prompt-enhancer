import { requestParts } from "../shared/request-preview.mjs";

export function renderRequest(container, audit, api) {
  const doc = container.ownerDocument;
  const element = (tag, value) => {
    const node = doc.createElement(tag);
    node.textContent = value;
    return node;
  };
  const section = (title, text, tag = "pre") => {
    const detail = doc.createElement("details");
    detail.className = "pe-fold";
    detail.append(element("summary", title), element(tag, text));
    return detail;
  };

  container.replaceChildren();
  if (!audit) return;
  const { request, apiFormat, templateName, endpoint, usedHistory } = audit;
  const meta = element("p", `${request.model} · ${apiFormat === "anthropic" ? "Claude Messages" : "Chat Completions"}`);
  meta.className = "pe-request-model";
  const template = element("small", `${templateName} · ${usedHistory ? "含近期对话" : "无历史"}`);
  container.append(meta, template);
  const actions = element("div", "");
  actions.className = "pe-actions";
  const budget = element("button", "估算请求 Token");
  budget.type = "button";
  budget.onclick = async () => {
    budget.disabled = true;
    const reply = await api.backend.invoke("countWorkbenchTokens", { texts: [JSON.stringify(request)] }).catch(() => null);
    budget.textContent = reply?.ok ? `请求 JSON 约 ${reply.counts[0]} Token · o200k_base` : "计数暂不可用，点击重试";
    budget.disabled = Boolean(reply?.ok);
  };
  const copy = element("button", "复制完整请求");
  copy.type = "button";
  copy.onclick = async () => {
    try {
      await doc.defaultView.navigator.clipboard.writeText(JSON.stringify(request));
      copy.textContent = "已复制完整请求";
    } catch {
      copy.textContent = "复制失败，展开 JSON 可手动复制";
    }
  };
  actions.append(copy, budget);
  container.append(actions);
  const parts = requestParts(request);
  container.append(section("系统指令", parts.system), section("用户消息", parts.user));
  container.append(section("原始请求 JSON", `POST ${endpoint}\n\n${JSON.stringify(request, null, 2)}`));
}
