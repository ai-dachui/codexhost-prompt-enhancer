import { requestEnhancement } from "../shared/enhance.mjs";
import { stringsFor } from "../shared/locale.mjs";
import { MAX_DRAFT_LENGTH } from "../shared/settings.mjs";

export function mountManualEnhance(section, api, signal) {
  section.innerHTML = `<summary>粘贴草稿增强</summary>
    <label>草稿<textarea data-input rows="4" placeholder="把要改写的草稿粘贴到这里"></textarea></label>
    <button type="button" data-run>用默认模板增强</button>
    <label hidden data-result>增强结果<textarea readonly rows="4"></textarea></label>
    <button type="button" hidden data-copy>复制结果</button><small role="status"></small>`;
  const draft = section.querySelector("[data-input]");
  const run = section.querySelector("[data-run]");
  const result = section.querySelector("[data-result]");
  const output = result.querySelector("textarea");
  const copy = section.querySelector("[data-copy]");
  const status = section.querySelector("[role=status]");
  draft.maxLength = MAX_DRAFT_LENGTH;
  let operation;
  function stop() {
    operation?.abort();
    operation = undefined;
    run.textContent = "用默认模板增强";
  }
  function clearResult() {
    stop();
    status.textContent = output.value = "";
    copy.hidden = result.hidden = true;
  }
  function reset() {
    clearResult();
    draft.value = "";
    section.open = false;
  }
  draft.addEventListener("input", clearResult, { signal });
  run.addEventListener("click", async () => {
    if (operation) {
      stop();
      status.textContent = "已取消。";
      return;
    }
    if (!draft.value.trim()) { draft.focus(); return; }
    clearResult();
    const current = new AbortController();
    operation = current;
    run.textContent = "取消增强";
    const strings = stringsFor(api.locale);
    try {
      const reply = await requestEnhancement(api, draft.value, current.signal, [], { kind: "default" });
      if (operation !== current) return;
      if (!reply?.ok || typeof reply.text !== "string") {
        status.textContent = strings[reply?.error] || strings.provider;
        return;
      }
      output.value = reply.text;
      result.hidden = copy.hidden = false;
    } catch {
      if (operation === current) status.textContent = strings.provider;
    } finally {
      if (operation === current) stop();
    }
  }, { signal });
  copy.addEventListener("click", async () => {
    try {
      await section.ownerDocument.defaultView.navigator.clipboard.writeText(output.value);
      status.textContent = "已复制。";
    } catch { output.focus(); output.select(); status.textContent = "请按 Ctrl+C 复制结果。"; }
  }, { signal });
  signal.addEventListener("abort", reset, { once: true });
  return { reset, stop };
}
