import { runJob } from "../shared/enhance.mjs";
import { localizedName, stringsFor, translate } from "../shared/locale.mjs";
import { completionUrl, MAX_PROMPT_LENGTH } from "../shared/settings.mjs";
import { MAX_USER_LENGTH } from "../shared/templates.mjs";
import { mountTrials } from "./trials.mjs";

export function mount(root, api) {
  const doc = root.ownerDocument;
  const page = doc.createElement("section");
  page.className = "pe pe-page";
  page.innerHTML = `
    <h2 data-text="title"></h2>
    <details class="pe-card pe-connection">
      <summary><strong data-text="modelConnection"></strong><span class="pe-status" role="status" data-model-status></span></summary>
      <form>
        <fieldset disabled>
          <div class="pe-fields">
            <label><span data-text="endpoint"></span><input type="url" name="baseUrl" maxlength="2048" spellcheck="false" placeholder="https://api.example.com/v1"></label>
            <label><span data-text="model"></span><input name="model" maxlength="256" autocomplete="off" spellcheck="false"></label>
            <label><span data-text="key"></span><input type="password" name="apiKey" maxlength="4096" autocomplete="new-password"></label>
          </div>
          <label class="pe-toggle" hidden><input type="checkbox" name="clearApiKey"><span data-text="removeKey"></span></label>
          <details class="pe-fold" data-advanced hidden>
            <summary data-text="reasoningOptions"></summary>
            <label><span data-text="reasoningEffort"></span><select name="reasoningEffort"></select></label>
          </details>
          <div class="pe-actions">
            <button type="button" data-test-model data-text="testModel"></button>
            <button type="submit" class="pe-primary" data-text="save"></button>
          </div>
        </fieldset>
      </form>
      <button type="button" data-reload-config data-text="reload" hidden></button>
    </details>
    <div class="pe-layout">
      <section class="pe-card pe-template-editor">
        <header class="pe-fields">
          <h3 data-text="templatePanel"></h3>
          <label><span class="pe-visually-hidden" data-text="chooseTemplate"></span><select data-edit-template></select></label>
        </header>
        <div class="pe-tabs" role="tablist">
          <button type="button" data-tab="system" role="tab" aria-selected="true" data-text="systemTab"></button>
          <button type="button" data-tab="user" role="tab" aria-selected="false" data-text="userTab" tabindex="-1"></button>
        </div>
        <div data-editor="system" role="tabpanel">
          <label><span class="pe-visually-hidden" data-text="systemTab"></span><textarea data-system rows="12"></textarea></label>
          <small data-text="referenceHelp"></small>
        </div>
        <div data-editor="user" role="tabpanel" hidden>
          <label><span class="pe-visually-hidden" data-text="userTab"></span><textarea data-user rows="12"></textarea></label>
          <div class="pe-actions">
            <button type="button" data-variable="{{draft}}">{{draft}}</button>
            <button type="button" data-variable="{{history}}">{{history}}</button>
          </div>
        </div>
        <div class="pe-actions">
          <button type="button" data-template-action="saveTemplate" data-text="saveTemplate" class="pe-primary"></button>
          <button type="button" data-template-action="restoreTemplate" data-text="restoreTemplate" hidden></button>
          <button type="button" data-template-action="setDefault" data-text="setDefault"></button>
          <button type="button" data-template-action="deleteTemplate" data-text="deleteTemplate" hidden></button>
        </div>
        <details class="pe-fold" data-save-as>
          <summary data-text="saveAsTemplate"></summary>
          <label><span data-text="newTemplateName"></span><input data-template-name maxlength="80"></label>
          <button type="button" data-template-action="addTemplate" data-text="saveAsTemplate"></button>
        </details>
        <p class="pe-status" role="status" data-workspace-status></p>
        <button type="button" data-reload-workspace data-text="reload" hidden></button>
      </section>
      <section class="pe-card pe-trials"></section>
    </div>`;
  root.append(page);
  const controller = new AbortController();
  const signal = controller.signal;
  const listen = { signal };
  const $ = (selector) => page.querySelector(selector);
  const form = $("form");
  const fields = $("form fieldset");
  const { baseUrl, model, apiKey, clearApiKey, reasoningEffort } = form.elements;
  const advanced = $("[data-advanced]");
  const editor = $("[data-edit-template]");
  const system = $("[data-system]");
  const user = $("[data-user]");
  system.maxLength = MAX_PROMPT_LENGTH;
  user.maxLength = MAX_USER_LENGTH;
  let locale = api.locale;
  let strings = stringsFor(locale);
  let config;
  let workspace;
  let modelStatus = "";
  let workspaceStatus = "";
  let formEfforts = [];
  let capabilityToken;
  let editingId;
  let templateDirty = false;
  let providerDirty = false;
  let testing = false;
  let saving = false;
  let editingWorkspace = false;

  const trials = mountTrials($(".pe-trials"), api, {
    signal, strings: () => strings, locale: () => locale, editing: () => ({ system: system.value, user: user.value }),
    config: () => config, refreshConfig, editWorkspace,
  });

  function message(value) {
    if (!value) return "";
    if (typeof value === "string") return strings[value] || strings.provider;
    return [strings[value.ok ? "modelPassed" : value.error] || strings.provider, value.status ? `HTTP ${value.status}` : "",
      value.retryAfter !== undefined ? `${value.retryAfter} s` : "",
      value.durationMs !== undefined ? `${value.durationMs} ms` : ""].filter(Boolean).join(" · ");
  }

  function addOption(select, value, name) {
    const option = doc.createElement("option");
    option.value = value;
    option.textContent = name;
    select.append(option);
  }

  function sameModel() {
    if (!config?.baseUrl || model.value.trim() !== config.model) return false;
    try { return completionUrl(baseUrl.value.trim()) === completionUrl(config.baseUrl); } catch { return false; }
  }

  function renderReasoning(selected = reasoningEffort.value) {
    reasoningEffort.replaceChildren();
    addOption(reasoningEffort, "", strings.modelDefault);
    for (const effort of formEfforts) addOption(reasoningEffort, effort, effort);
    reasoningEffort.value = formEfforts.includes(selected) ? selected : "";
    advanced.hidden = !formEfforts.length;
    if (advanced.hidden) advanced.open = false;
  }

  function renderModel() {
    $("[data-model-status]").textContent = message(modelStatus);
    $("[data-reload-config]").hidden = !["conflict", "configError", "loadError", "reasoningUnsupported"].includes(modelStatus?.error ?? modelStatus);
    fields.disabled = !config || testing || saving;
    clearApiKey.parentElement.hidden = !config?.hasApiKey;
    apiKey.placeholder = config?.hasApiKey && sameModel() ? strings.keySaved : "";
  }

  function setConfig(next, preserve = false) {
    config = next;
    capabilityToken = undefined;
    if (!preserve) {
      baseUrl.value = next.baseUrl;
      model.value = next.model;
      apiKey.value = "";
      clearApiKey.checked = false;
      providerDirty = false;
    }
    formEfforts = sameModel() ? next.efforts : [];
    renderReasoning(preserve ? reasoningEffort.value : next.reasoningEffort);
    renderModel();
    trials.configChanged();
  }

  async function refreshConfig(preserve = providerDirty) {
    try {
      const result = await api.backend.invoke("getConfig");
      if (signal.aborted) return;
      if (!result.ok) {
        modelStatus = result;
        return;
      }
      if (!config || config.revision !== result.config.revision || !preserve) {
        modelStatus = result.config.reasoningInvalid ? "reasoningUnsupported" : "";
        setConfig(result.config, preserve);
      }
      return result.config;
    } catch {
      if (!signal.aborted) modelStatus = "loadError";
    } finally {
      if (!signal.aborted) renderModel();
    }
  }

  function configInput(event) {
    providerDirty = true;
    modelStatus = "";
    if (event.target !== reasoningEffort) {
      capabilityToken = undefined;
      const matches = sameModel() && !apiKey.value && !clearApiKey.checked;
      formEfforts = matches ? config.efforts : [];
      renderReasoning(config.reasoningEffort);
    }
    renderModel();
  }

  function modelInput() {
    return {
      baseUrl: baseUrl.value, model: model.value, apiKey: apiKey.value, clearApiKey: clearApiKey.checked,
      reasoningEffort: reasoningEffort.value, ...(capabilityToken ? { capabilityToken } : {}),
    };
  }

  function findTemplate() {
    return workspace?.templates.find((item) => item.id === editingId);
  }

  function renderEditor() {
    editor.replaceChildren();
    if (workspace) {
      for (const item of workspace.templates) {
        const suffix = item.id === workspace.defaultTemplateId ? ` · ${strings.defaultTemplate}` : "";
        addOption(editor, item.id, localizedName(item, locale) + suffix);
      }
      if (editingId && !findTemplate()) addOption(editor, editingId, strings.templateMissing);
      editor.value = editingId;
    }
    const item = findTemplate();
    editor.disabled = !workspace || editingWorkspace;
    system.disabled = user.disabled = !workspace || editingWorkspace;
    for (const button of page.querySelectorAll("[data-template-action]")) {
      const action = button.dataset.templateAction;
      button.hidden = (action === "restoreTemplate" && !item?.builtin) || (action === "deleteTemplate" && (!item || item.builtin)) ||
        (action === "setDefault" && item?.id === workspace?.defaultTemplateId);
      button.disabled = !workspace || editingWorkspace || (action !== "addTemplate" && !item);
    }
    $("[data-workspace-status]").textContent = message(workspaceStatus);
    $("[data-reload-workspace]").hidden = !["conflict", "loadError", "configError"].includes(workspaceStatus?.error ?? workspaceStatus);
  }

  function selectTemplate(id) {
    editingId = id;
    const item = findTemplate();
    system.value = item?.system ?? "";
    user.value = item?.user ?? "";
    templateDirty = false;
    renderEditor();
    trials.editingChanged();
  }

  function showWorkspace(next, resetEditor = false) {
    workspace = next;
    if (resetEditor || !templateDirty) selectTemplate(findTemplate()?.id ?? next.defaultTemplateId);
    else renderEditor();
    trials.update(next);
  }

  async function refreshWorkspace() {
    try {
      const result = await api.backend.invoke("getWorkspace");
      if (signal.aborted) return;
      workspaceStatus = result.ok ? "" : result;
      if (result.ok) showWorkspace(result.workspace);
    } catch {
      if (!signal.aborted) workspaceStatus = "loadError";
    } finally {
      if (!signal.aborted) renderEditor();
    }
  }

  async function editWorkspace(operation) {
    if (!workspace || editingWorkspace) return { ok: false, error: "busy" };
    editingWorkspace = true;
    renderEditor();
    try {
      const result = await api.backend.invoke("editWorkspace", { expectedRevision: workspace.revision, operation });
      if (signal.aborted) return;
      workspaceStatus = result.ok ? "saved" : result;
      if (result.ok) {
        if (operation.type === "addTemplate") editingId = result.workspace.templates.at(-1).id;
        const reset = ["addTemplate", "saveTemplate", "restoreTemplate", "deleteTemplate"].includes(operation.type);
        showWorkspace(result.workspace, reset);
      }
      return result;
    } catch {
      workspaceStatus = "saveError";
      return { ok: false, error: "saveError" };
    } finally {
      editingWorkspace = false;
      if (!signal.aborted) renderEditor();
    }
  }

  form.addEventListener("input", configInput, listen);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!config || testing || saving) return;
    const input = { ...modelInput(), expectedRevision: config.revision };
    saving = true;
    modelStatus = "saving";
    renderModel();
    try {
      const result = await api.backend.invoke("saveConfig", input);
      if (signal.aborted) return;
      modelStatus = result.ok ? "saved" : result;
      if (result.ok) setConfig(result.config);
    } catch {
      if (!signal.aborted) modelStatus = "saveError";
    } finally {
      saving = false;
      if (!signal.aborted) renderModel();
    }
  }, listen);
  $("[data-test-model]").addEventListener("click", async () => {
    if (!config || testing || saving) return;
    const input = modelInput();
    testing = true;
    modelStatus = "testingModel";
    renderModel();
    try {
      const result = await runJob(api, "startModelTest", input, signal);
      if (signal.aborted) return;
      modelStatus = result;
      if (result.ok) {
        formEfforts = result.efforts;
        capabilityToken = result.capabilityToken;
        renderReasoning(input.reasoningEffort);
      } else if (result.error === "reasoningUnsupported") {
        formEfforts = [];
        capabilityToken = undefined;
        renderReasoning("");
      }
    } catch {
      if (!signal.aborted) modelStatus = "provider";
    } finally {
      testing = false;
      if (!signal.aborted) renderModel();
    }
  }, listen);
  $("[data-reload-config]").addEventListener("click", () => void refreshConfig(), listen);
  $("[data-reload-workspace]").addEventListener("click", refreshWorkspace, listen);

  editor.addEventListener("change", () => selectTemplate(editor.value), listen);
  function onTextEdit() {
    templateDirty = true;
    trials.editingChanged();
  }
  system.addEventListener("input", onTextEdit, listen);
  user.addEventListener("input", onTextEdit, listen);

  function selectTab(target, focus = false) {
    for (const tab of page.querySelectorAll("[data-tab]")) {
      const selected = tab.dataset.tab === target;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(`[data-editor="${tab.dataset.tab}"]`).hidden = !selected;
      if (selected && focus) tab.focus();
    }
  }
  $(".pe-tabs").addEventListener("click", (event) => {
    if (event.target.dataset.tab) selectTab(event.target.dataset.tab);
  }, listen);
  $(".pe-tabs").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    selectTab(event.key === "Home" ? "system" : event.key === "End" || event.target.dataset.tab === "system" ? "user" : "system", true);
  }, listen);

  for (const button of page.querySelectorAll("[data-variable]")) {
    button.addEventListener("click", () => {
      if (user.disabled) return;
      const variable = button.dataset.variable;
      const index = user.value.indexOf(variable);
      user.focus();
      if (index >= 0) return user.setSelectionRange(index, index + variable.length);
      if (user.value.length - (user.selectionEnd - user.selectionStart) + variable.length > user.maxLength) return;
      user.setRangeText(variable, user.selectionStart, user.selectionEnd, "end");
      onTextEdit();
    }, listen);
  }

  for (const button of page.querySelectorAll("[data-template-action]")) {
    button.addEventListener("click", async () => {
      const type = button.dataset.templateAction;
      const operation = { type, id: editingId };
      if (type === "addTemplate" || type === "saveTemplate") Object.assign(operation, { system: system.value, user: user.value });
      if (type === "addTemplate") operation.name = $("[data-template-name]").value;
      const result = await editWorkspace(operation);
      if (result?.ok && type === "addTemplate" && !signal.aborted) {
        $("[data-template-name]").value = "";
        $("[data-save-as]").open = false;
      }
    }, listen);
  }

  function updateLocale() {
    translate(page, strings);
    renderEditor();
    renderReasoning();
    renderModel();
    trials.translate();
  }

  const unsubscribe = api.onLocaleChange((next) => {
    locale = next;
    strings = stringsFor(locale);
    updateLocale();
  });
  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    api.signal.removeEventListener("abort", dispose);
    unsubscribe();
    page.remove();
  }
  api.signal.addEventListener("abort", dispose, { once: true });
  if (api.signal.aborted) dispose();
  else {
    updateLocale();
    void refreshConfig();
    void refreshWorkspace();
  }
  return dispose;
}
