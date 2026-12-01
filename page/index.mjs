import { runJob } from "../shared/enhance.mjs";
import { railPreview, railStyle } from "../shared/rail.mjs";
import { localizedName, stringsFor, translate } from "../shared/locale.mjs";
import { completionUrl, MAX_PROMPT_LENGTH } from "../shared/settings.mjs";
import { MAX_USER_LENGTH, validateTemplate } from "../shared/templates.mjs";
import { mountTrials } from "./trials.mjs";
import { mountRewriteHistory } from "./rewrite-history.mjs";
import { mountTabs } from "./tabs.mjs";
import { mountPromptLibrary } from "../shared/prompt-library-ui.mjs";

export function mount(root, api) {
  const doc = root.ownerDocument;
  const page = doc.createElement("section");
  page.className = "pe pe-page";
  page.innerHTML = `
    <header class="pe-workbench-header">
      <h2 data-text="title"></h2>
      <button type="button" class="pe-model-chip" data-open-model aria-haspopup="dialog">
        <span data-model-name></span><span aria-hidden="true">⌄</span>
      </button>
    </header>
    <nav class="pe-workbench-tabs" data-page-tabs role="tablist" aria-label="Prompt++">
      <button type="button" id="pe-trials-tab" role="tab" aria-selected="true" aria-controls="pe-trials-view" data-view="trials">试跑</button>
      <button type="button" id="pe-rewrites-tab" role="tab" aria-selected="false" aria-controls="pe-rewrites-view" data-view="rewrites" tabindex="-1">改写记录</button>
      <button type="button" id="pe-library-tab" role="tab" aria-selected="false" aria-controls="pe-library-view" data-view="library" tabindex="-1">提示词库</button>
    </nav>
    <section id="pe-trials-view" role="tabpanel" aria-labelledby="pe-trials-tab" class="pe-trials"></section>
    <section id="pe-rewrites-view" role="tabpanel" aria-labelledby="pe-rewrites-tab" hidden></section>
    <section id="pe-library-view" class="pe-card" role="tabpanel" aria-labelledby="pe-library-tab" hidden></section>
    <dialog class="pe-drawer pe-connection" data-model-dialog aria-labelledby="pe-model-title">
      <header class="pe-drawer-heading"><h3 id="pe-model-title" data-text="modelConnection"></h3><button type="button" data-close-model data-text="close"></button></header>
      <form>
        <fieldset disabled>
          <div class="pe-fields">
            <label><span data-text="apiFormat"></span><select name="apiFormat"><option value="openai">Chat Completions</option><option value="anthropic">Claude Messages</option></select></label>
            <label><span data-text="endpoint"></span><input type="url" name="baseUrl" maxlength="2048" spellcheck="false" placeholder="https://api.example.com/v1"></label>
            <label><span data-text="model"></span><span class="pe-model-picker"><input name="model" list="pe-provider-models" maxlength="256" autocomplete="off" spellcheck="false"><button type="button" data-list-models>拉取模型</button></span>
              <datalist id="pe-provider-models"></datalist></label>
            <label><span data-text="key"></span><input type="password" name="apiKey" maxlength="4096" autocomplete="new-password"></label>
          </div>
          <label class="pe-toggle" hidden><input type="checkbox" name="clearApiKey"><span data-text="removeKey"></span></label>
          <details class="pe-fold" data-advanced hidden>
            <summary data-text="reasoningOptions"></summary>
            <label><span data-text="reasoningEffort"></span><select name="reasoningEffort"></select></label>
          </details>
          <details class="pe-fold">
            <summary>费用估算</summary>
            <div class="pe-price-fields">
              <label>输入 USD / 百万 Token<input name="inputPrice" type="number" min="0" max="1000000" step="any"></label>
              <label>输出 USD / 百万 Token<input name="outputPrice" type="number" min="0" max="1000000" step="any"></label>
            </div>
            <small>可留空。仅在服务商未返回费用时使用，按普通输入和输出费率估算。</small>
          </details>
          <div class="pe-actions">
            <button type="button" data-test-model data-text="testModel"></button>
            <button type="submit" class="pe-primary" data-text="save"></button>
          </div>
        </fieldset>
      </form>
      <p class="pe-status" role="status" data-model-status></p>
      <p class="pe-status" role="status" data-list-status></p>
      <select data-model-choices aria-label="已拉取的模型" hidden></select>
      <label>增强按钮位置<select data-placement><option value="auto">自动（沿用已有位置）</option><option value="inline">提交键左侧</option><option value="floating">右侧悬浮</option></select></label>
      <fieldset class="pe-rail-choices" data-rail-choices hidden>
        <legend>右侧悬浮外观</legend>
        <label><input type="radio" name="rightRailStyle" value="corner">${railPreview("corner")}<span>主图标＋角标</span></label>
        <label><input type="radio" name="rightRailStyle" value="vertical">${railPreview("vertical")}<span>纵向贴边</span></label>
      </fieldset>
      <label class="pe-toggle"><input type="checkbox" data-success-popup>增强完成后显示提示条</label>
      <small data-placement-status role="status" hidden></small>
      <button type="button" data-reload-config data-text="reload" hidden></button>
    </dialog>
    <dialog class="pe-instruction-dialog" data-instruction-dialog aria-labelledby="pe-instruction-title">
      <header class="pe-editor-heading">
        <h3 id="pe-instruction-title" data-instruction-title></h3>
        <button type="button" data-close-instruction><span aria-hidden="true">×</span></button>
      </header>
      <section class="pe-template-editor">
        <div class="pe-editor-navigation">
          <div class="pe-tabs pe-editor-tabs" role="tablist" aria-label="模板编辑器">
            <button type="button" id="pe-template-system-tab" data-tab="system" role="tab" aria-selected="true" aria-controls="pe-template-system" data-text="systemTab"></button>
            <button type="button" id="pe-template-user-tab" data-tab="user" role="tab" aria-selected="false" aria-controls="pe-template-user" data-text="userTab" tabindex="-1"></button>
          </div>
          <label><span class="pe-visually-hidden" data-text="chooseTemplate"></span><select data-edit-template></select></label>
        </div>
        <div class="pe-editor-body pe-template-fields">
          <div id="pe-template-system" data-editor="system" role="tabpanel" aria-labelledby="pe-template-system-tab">
            <label><span class="pe-visually-hidden" data-text="systemTab"></span><textarea data-system rows="12"></textarea></label>
            <small data-text="referenceHelp"></small>
          </div>
          <div id="pe-template-user" data-editor="user" role="tabpanel" aria-labelledby="pe-template-user-tab" hidden>
            <label><span class="pe-visually-hidden" data-text="userTab"></span><textarea data-user rows="12" spellcheck="false"></textarea></label>
            <div class="pe-actions pe-editor-variables">
              <button type="button" data-variable="{{draft}}">{{draft}}</button>
              <button type="button" data-variable="{{history}}">{{history}}</button>
            </div>
          </div>
          <details class="pe-editor-details" data-save-as>
            <summary data-text="manageTemplate"></summary>
            <label><span data-text="newTemplateName"></span><input data-template-name maxlength="80"></label>
            <div class="pe-actions">
              <button type="button" data-template-action="addTemplate" data-text="saveAsTemplate"></button>
              <button type="button" data-template-action="setDefault" data-text="setDefault"></button>
              <button type="button" data-template-action="restoreTemplate" data-text="restoreTemplate" hidden></button>
              <button type="button" data-template-action="deleteTemplate" data-text="deleteTemplate" hidden></button>
            </div>
          </details>
        </div>
        <footer class="pe-editor-footer">
          <p class="pe-status" role="status" data-workspace-status></p>
          <div class="pe-actions pe-editor-save">
            <button type="button" data-reload-workspace data-text="reload" hidden></button>
            <button type="button" class="pe-editor-quiet" data-try-instruction data-text="tryEditing"></button>
            <button type="button" data-template-action="saveTemplate" data-text="saveTemplate" class="pe-primary"></button>
          </div>
        </footer>
      </section>
      <section class="pe-discard" data-discard hidden>
        <p role="status">有未保存的指令。</p>
        <div class="pe-actions">
          <button type="button" class="pe-primary" data-keep-editing>继续编辑</button>
          <button type="button" data-discard-instruction>放弃更改</button>
        </div>
      </section>
    </dialog>`;
  root.append(page);
  const controller = new AbortController();
  const signal = controller.signal;
  const listen = { signal };
  const $ = (selector) => page.querySelector(selector);
  const rewrites = mountRewriteHistory($("#pe-rewrites-view"), api, signal);
  const library = mountPromptLibrary($("#pe-library-view"), api, signal);
  const modelDialog = $("[data-model-dialog]");
  const instructionDialog = $("[data-instruction-dialog]");
  const form = modelDialog.querySelector("form");
  const fields = form.querySelector("fieldset");
  const { baseUrl, model, apiFormat, apiKey, clearApiKey, reasoningEffort, inputPrice, outputPrice } = form.elements;
  let modelQuery=0, placementRevision=0;
  const placement=$("[data-placement]");
  const railChoices=$("[data-rail-choices]"), placementStatus=$("[data-placement-status]");
  let savedPlacement={};
  function applyPlacement(value){
    savedPlacement=value||{};
    $("[data-success-popup]").checked=value?.showEnhanceSuccess===true;
    placement.value=["inline","floating"].includes(value?.composerPlacement)?value.composerPlacement:"auto";
    railChoices.hidden=placement.value!=="floating";
    railChoices.querySelector('[value="'+railStyle(value)+'"]').checked=true;
  }
  const offPlacement=api.storage.onChange(value=>{placementRevision++;applyPlacement(value);});
  void api.storage.get().then(value=>{if(!signal.aborted&&!placementRevision)applyPlacement(value);}).catch(()=>{});
  async function savePlacement(key,next){
    placement.disabled=railChoices.disabled=$("[data-success-popup]").disabled=true;
    placementStatus.hidden=true;
    try{
      const existing=await api.storage.get();
      const updated={...existing,[key]:next};
      const revision=placementRevision;
      await api.storage.set(updated);
      if(!signal.aborted && revision===placementRevision)applyPlacement(updated);
    }catch{
      if(!signal.aborted){
        applyPlacement(savedPlacement);
        placementStatus.textContent="外观设置保存失败，请重试。";placementStatus.hidden=false;
      }
    }finally{placement.disabled=railChoices.disabled=$("[data-success-popup]").disabled=false;}
  }
  placement.addEventListener("change",()=>void savePlacement("composerPlacement",placement.value),listen);
  $("[data-success-popup]").addEventListener("change",e=>void savePlacement("showEnhanceSuccess",e.target.checked),listen);
  railChoices.addEventListener("change",event=>{
    if(event.target.matches('input[name="rightRailStyle"]:checked'))void savePlacement("rightRailStyle",event.target.value);
  },listen);
  function invalidateModels(){
    modelQuery++;$("#pe-provider-models").replaceChildren();
    $("[data-model-choices]").replaceChildren();$("[data-model-choices]").hidden=true;
    $("[data-list-models]").disabled=false;$("[data-list-status]").textContent="";
  }
  $("[data-model-choices]").addEventListener("change",e=>{
    if(!e.target.value)return;
    model.value=e.target.value;model.dispatchEvent(new doc.defaultView.Event("input",{bubbles:true}));model.focus();
  },listen);
  $("[data-list-models]").addEventListener("click",async()=>{
    if(!config)return;
    const ticket=++modelQuery,btn=$("[data-list-models]"),status=$("[data-list-status]");
    btn.disabled=true;status.textContent="正在拉取模型…";
    try{
      const response=await api.backend.invoke("listProviderModels",{...modelInput(),expectedRevision:config.revision});
      if(ticket!==modelQuery||signal.aborted)return;
      if(!response.ok){status.textContent=message(response)+" 可手动填写模型 ID。";return;}
      const list=$("#pe-provider-models");list.replaceChildren();
      const choices=$("[data-model-choices]");choices.replaceChildren();addOption(choices,"","选择模型");
      for(const id of response.models){addOption(list,id,id);addOption(choices,id,id);}
      choices.hidden=!response.models.length;
      status.textContent=response.models.length?"已拉取 "+response.models.length+" 个模型"+(response.truncated?"（已达列表上限）":"")+"，可在模型 ID 中选择。":"列表为空，可手动填写模型 ID。";
      if(response.models.length)choices.focus();else model.focus();
    }catch{if(ticket===modelQuery&&!signal.aborted)status.textContent="拉取失败，可手动填写模型 ID。";}
    finally{if(ticket===modelQuery)btn.disabled=false;}
  },listen);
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
  let discardAction;

  const trials = mountTrials($(".pe-trials"), api, {
    signal, strings: () => strings, locale: () => locale, editing: () => ({ system: system.value, user: user.value }),
    config: () => config, refreshConfig, editWorkspace, openInstruction,
  });
  mountTabs($("[data-page-tabs]"), signal, (view) => {
    $("#pe-trials-view").hidden = view !== "trials";
    $("#pe-rewrites-view").hidden = view !== "rewrites";
    $("#pe-library-view").hidden = view !== "library";
    if (view === "library") void library.open();
    if (view === "rewrites") void rewrites.open();
  });

  $("[data-open-model]").addEventListener("click", () => modelDialog.showModal(), listen);
  $("[data-close-model]").addEventListener("click", () => modelDialog.close(), listen);

  function openInstruction(ref) {
    if (!workspace) return;
    $("[data-discard]").hidden = true;
    discardAction = undefined;
    const target = ref?.id ?? workspace.defaultTemplateId;
    if (ref?.kind !== "editing" && !templateDirty) selectTemplate(target);
    renderInstructionTitle();
    instructionDialog.showModal();
    if (ref?.kind !== "editing" && templateDirty && editingId !== target) {
      confirmDiscard(() => selectTemplate(target));
    }
  }

  function renderInstructionTitle() {
    $("[data-instruction-title]").textContent = strings.templatePanel;
    $("[data-close-instruction]").setAttribute("aria-label", strings.closeEditor);
  }

  function closeInstruction() {
    if (editingWorkspace) return;
    const dirty = templateDirty;
    if (!dirty) return instructionDialog.close();
    confirmDiscard(() => {
      selectTemplate(findTemplate()?.id ?? workspace.defaultTemplateId);
      instructionDialog.close();
    });
  }

  function confirmDiscard(action) {
    discardAction = action;
    $("[data-discard]").hidden = false;
    $("[data-keep-editing]").focus();
  }

  $("[data-close-instruction]").addEventListener("click", closeInstruction, listen);
  instructionDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeInstruction();
  }, listen);
  $("[data-keep-editing]").addEventListener("click", () => {
    discardAction = undefined;
    $("[data-discard]").hidden = true;
    $("[data-editor]:not([hidden]) textarea").focus();
  }, listen);
  $("[data-discard-instruction]").addEventListener("click", () => {
    if (editingWorkspace) return;
    const action = discardAction;
    discardAction = undefined;
    $("[data-discard]").hidden = true;
    action?.();
  }, listen);
  $("[data-try-instruction]").addEventListener("click", () => {
    if (!workspace || editingWorkspace) return;
    const valid = validateTemplate({ system: system.value, user: user.value });
    if (!valid.ok) {
      workspaceStatus = valid;
      return renderEditor();
    }
    trials.useEditing();
    instructionDialog.close();
  }, listen);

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
    if (!config?.baseUrl || apiFormat.value !== (config.apiFormat ?? "openai") || model.value.trim() !== config.model) return false;
    try { return completionUrl(baseUrl.value.trim(), apiFormat.value) === completionUrl(config.baseUrl, apiFormat.value); } catch { return false; }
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
    $("[data-model-name]").textContent = config?.model || strings.modelConnection;
    $("[data-open-model]").title = strings.modelConnection;
    $("[data-open-model]").setAttribute("aria-label", [strings.modelConnection, config?.model].filter(Boolean).join(" · "));
    $("[data-reload-config]").hidden = !["conflict", "configError", "loadError", "reasoningUnsupported"].includes(modelStatus?.error ?? modelStatus);
    fields.disabled = !config || testing || saving;
    clearApiKey.parentElement.hidden = !config?.hasApiKey;
    apiKey.placeholder = config?.hasApiKey && sameModel() ? strings.keySaved : "";
  }

  function setConfig(next, preserve = false) {
    invalidateModels();
    config = next;
    capabilityToken = undefined;
    if (!preserve) {
      baseUrl.value = next.baseUrl;
      model.value = next.model;
      apiFormat.value = next.apiFormat ?? "openai";
      apiKey.value = "";
      clearApiKey.checked = false;
      inputPrice.value = next.prices?.input ?? "";
      outputPrice.value = next.prices?.output ?? "";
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
    if([apiFormat,baseUrl,apiKey,clearApiKey].includes(event.target))invalidateModels();
    providerDirty = true;
    modelStatus = "";
    if ([apiFormat, baseUrl, model].includes(event.target)) {
      const prices = sameModel() ? config.prices : null;
      inputPrice.value = prices?.input ?? "";
      outputPrice.value = prices?.output ?? "";
    }
    if ([inputPrice, outputPrice].includes(event.target)) return renderModel();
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
      baseUrl: baseUrl.value, model: model.value, apiFormat: apiFormat.value, apiKey: apiKey.value, clearApiKey: clearApiKey.checked,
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
    $("[data-try-instruction]").disabled = !workspace || editingWorkspace;
    for (const button of page.querySelectorAll("[data-template-action]")) {
      const action = button.dataset.templateAction;
      button.hidden = (action === "restoreTemplate" && !item?.builtin) || (action === "deleteTemplate" && (!item || item.builtin)) ||
        (action === "setDefault" && item?.id === workspace?.defaultTemplateId);
      button.disabled = !workspace || editingWorkspace || (action !== "addTemplate" && !item);
    }
    $("[data-workspace-status]").textContent = message(workspaceStatus);
    $("[data-reload-workspace]").hidden = !["conflict", "loadError", "configError"].includes(workspaceStatus?.error ?? workspaceStatus);
    renderInstructionTitle();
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
    const prices = inputPrice.value || outputPrice.value ? { input: inputPrice.valueAsNumber, output: outputPrice.valueAsNumber } : null;
    if (prices && (!inputPrice.value || !outputPrice.value)) {
      modelStatus = "invalidRates";
      return renderModel();
    }
    const input = { ...modelInput(), prices, expectedRevision: config.revision };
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

  editor.addEventListener("change", () => {
    const next = editor.value;
    if (!templateDirty) return selectTemplate(next);
    editor.value = editingId;
    confirmDiscard(() => {
      selectTemplate(next);
      editor.focus();
    });
  }, listen);
  function onTextEdit() {
    const current = findTemplate();
    templateDirty = system.value !== current?.system || user.value !== current?.user;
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
    offPlacement?.();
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
