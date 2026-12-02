import { echoesEvidence, identityHolds, inspectIdentity, readScopedContext, sameMessages } from "../shared/context.mjs";
import { activeDraft, captureDraft, eligible, readDraft, rewriteSegments, writeDraft } from "../shared/draft.mjs";
import { readReferencePlan, referencesIntact } from "../shared/references.mjs";
import { installDock } from "../shared/dock.mjs";
import { requestEnhancement } from "../shared/enhance.mjs";
import { stringsFor, translate, localizedName } from "../shared/locale.mjs";
import { MAX_DRAFT_LENGTH } from "../shared/settings.mjs";
import { renderRequest } from "./request.mjs";
import { mountWorkbench } from "./workbench.mjs";
import { desktopOptions } from "./desktop-options.mjs";
import { railGlyph, toolIcon } from "../shared/rail.mjs";


export function mount(root, api) {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const hostTarget = api.hostTarget;
  const widget = doc.createElement("section");
  widget.className = "pe pe-widget";
  const desktop = hostTarget === "desktop";
  widget.toggleAttribute("data-desktop", desktop);
  widget.innerHTML = `
    <p class="pe-visually-hidden" role="status" aria-live="polite"></p>
    <div class="pe-panel" data-menu="history" hidden>
      <label class="pe-toggle"><span data-text="context"></span><input type="checkbox" data-action="context"></label>
      <small data-history-note></small>
      <details><summary data-text="chooseMessages"></summary><div class="pe-history-scroll" tabindex="0"></div></details>
    </div>
    <div class="pe-panel pe-template-menu" data-menu="templates" hidden>
      <strong data-text="chooseTemplate"></strong><div data-catalog></div><small data-catalog-error></small>
      <button type="button" data-action="preview-request" hidden>预览本次请求</button>
      <button type="button" data-action="insert-prompt">插入提示词…</button>
    </div>
    <div class="pe-panel pe-request" data-menu="request" hidden>
      <header class="pe-request-header">
        <strong data-request-title></strong>
        <button type="button" data-action="close-request" data-text="close"></button>
      </header>
      <p class="pe-status" data-request-status role="status"></p>
      <div data-request-content></div>
      <div class="pe-actions">
        <button type="button" data-action="refresh-request" hidden>刷新预览</button>
        <button type="button" class="pe-primary" data-action="confirm-request" hidden>确认并增强</button>
      </div>
    </div>
    <div class="pe-panel pe-result" data-menu="result" hidden>
      <label><span data-text="originalDraft"></span><textarea data-before rows="3" readonly></textarea></label>
      <label><span data-text="enhancedDraft"></span><textarea data-after rows="3" readonly></textarea></label>
      <button type="button" data-action="copy" data-text="copy"></button>
    </div>
    <div class="pe-result-bar" hidden>
      <p class="pe-status"></p>
      <button type="button" data-action="result" data-text="lookBeforeAfter" aria-expanded="false" hidden></button>
      <button type="button" data-action="request" aria-expanded="false" hidden>发送内容</button>
      <button type="button" data-action="undo" data-text="undo" hidden></button>
      <button type="button" data-action="dismiss" data-text="close" hidden></button>
    </div>
    <div class="pe-toolbar">
      <button type="button" class="pe-edge-action pe-history-trigger" data-action="history" aria-expanded="false"><span class="pe-clock" aria-hidden="true"></span></button>
      <button type="button" class="pe-trigger pe-rail-main" data-action="enhance">
        <span class="pe-spark" aria-hidden="true">✦</span><span class="pe-rail-glyph" aria-hidden="true">${railGlyph.enhance}</span><span class="pe-trigger-label"></span>
      </button>
      <button type="button" class="pe-edge-action pe-template-trigger" data-action="templates" aria-expanded="false"><span aria-hidden="true">⌄</span></button>
    </div>`;
  root.append(widget);
  let optionsRoot;
  const $ = (selector) => widget.querySelector(selector) || optionsRoot?.querySelector(selector);
  const controls = new Map([...widget.querySelectorAll("[data-action]")].map(el=>[el.dataset.action,el]));
  const action = (name) => controls.get(name);
  const toolbar = $(".pe-toolbar");
  const historyButton = action("history");
  const templateButton = action("templates");
  const enhance = action("enhance");
  const undo = action("undo");
  const historyToggle = action("context");
  const historyDetails = $("[data-menu=history] details");
  const historyRows = $(".pe-history-scroll");
  const controller = new AbortController();
  const signal = controller.signal;
  const listen = { signal };
  const composing = new WeakSet();
  let language = api.locale;
  let strings = stringsFor(language);
  let lastFocused;
  let currentBoundary;
  let frame = 0;
  let status = "";
  let menu = "";
  let run;
  let undoing = false;
  let result;
  let requestView;
  let lastAudit;
  let shownAudit;
  let restore;
  const parkedRestores=new Map();
  let resumeTimer;
  let successPopup=!desktop, noticeMode="auto";
  let templateId;
  let preferHistory=false, savingChoice=false, awaitingHistory=false;
  let catalog;
  let catalogError = "";
  let catalogSequence = 0;
  let previewHistory;
  let historyIdentity;
  let historySnapshot;
  let historyReviewed = false;
  const excluded = new Set();

  const getEditor = () => activeDraft(doc, hostTarget, lastFocused);
  if(desktop){
    const historyPanel=$('[data-menu="history"]'),templatesPanel=$('[data-menu="templates"]');
    optionsRoot=desktopOptions(doc,{templateButton,historyToggle,historyDetails,
      historyNote:$("[data-history-note]"),catalog:$("[data-catalog]"),error:$("[data-catalog-error]"),
      preview:action("preview-request"),insert:action("insert-prompt")});
    historyPanel.remove();templatesPanel.remove();historyButton.remove();
  }
  const workbench = mountWorkbench(root, api, signal, getEditor, composing, () => Boolean(run || undoing), optionsRoot);
  action("insert-prompt").addEventListener("click", () => { menu = ""; render(); workbench.open("library"); }, listen);
  const dock = installDock(widget, enhance, signal, hostTarget, getEditor, api.storage,shape=>{
    workbench.placeLauncher(shape,toolbar);
    toolbar.classList.toggle("pe-rail-frame",Boolean(shape));
    if(shape)toolbar.dataset.shape=shape;else delete toolbar.dataset.shape;
  },workbench.fallbackAccess);
  workbench.launcher.addEventListener("click",()=>{
    if(menu){menu="";render();}
  },listen);
  const selectedTemplate = () => catalog?.templates.find((template) => template.id === (templateId ?? catalog.defaultTemplateId));
  const selectedHistory = () => (historySnapshot ?? []).filter((item) => !excluded.has(item.key));

  function recordAppliedRewrite(response) {
    const id = response.rewriteId;
    if (!id) return;
    void api.backend.invoke("markRewriteApplied", { id, before: result.before, after: result.after }).catch(() => {});
  }

  function renderAudit(running) {
    const previewing = requestView?.kind === "preview";
    const audit = previewing ? requestView.audit : lastAudit;
    $("[data-request-title]").textContent = previewing ? "请求预览" : "本次发给模型的内容";
    const note = $("[data-request-status]");
    note.textContent = requestView?.message || (previewing && audit ? "确认后才会调用模型。" : "");
    note.hidden = !note.textContent;
    action("refresh-request").hidden = !previewing;
    action("refresh-request").disabled = running;
    action("confirm-request").hidden = !previewing;
    action("confirm-request").disabled = running || !audit || Boolean(requestView?.stale);
    action("preview-request").hidden = !desktop || !getEditor();
    action("preview-request").disabled = running;
    action("request").hidden = !lastAudit;
    if (shownAudit !== audit) {
      shownAudit = audit;
      renderRequest($("[data-request-content]"), audit, api);
    }
  }

  function render() {
    translate(widget, strings);
    if(desktop)translate(optionsRoot,strings);
    const running = Boolean(run || undoing);
    const working = Boolean(run && !run.applying);
    enhance.disabled = Boolean(run?.applying || undoing || (desktop && (previewHistory===undefined||savingChoice)));
    const key=!running&&workbench.shortcut();
    const enhanceLabel = working ? strings.cancelEnhance : run ? strings.applying : ({library:"提示词库",chat:"小地图",settings:"增强选项"})[key]||strings.enhance;
    const glyph=enhance.querySelector(".pe-rail-glyph");
    if(glyph.dataset.icon!==(key||"enhance")){glyph.dataset.icon=key||"enhance";glyph.innerHTML=key?toolIcon(key):railGlyph.enhance;}
    enhance.querySelector(".pe-trigger-label").textContent = enhanceLabel;
    enhance.setAttribute("aria-label",enhanceLabel);
    enhance.title=enhanceLabel;
    enhance.setAttribute("aria-busy", String(Boolean(run)));
    toolbar.toggleAttribute("data-working", Boolean(run));
    historyButton.title = strings.context;
    templateButton.title = desktop?strings.rewriteTemplate:templateId && selectedTemplate()?localizedName(selectedTemplate(),language):strings.chooseTemplate;
    historyButton.setAttribute("aria-label", strings.context);
    templateButton.setAttribute("aria-label", desktop?strings.rewriteTemplate:strings.chooseTemplate);
    historyButton.toggleAttribute("data-active", Boolean(historyIdentity));
    templateButton.toggleAttribute("data-active", Boolean(templateId));
    historyButton.disabled = templateButton.disabled = running || savingChoice || previewHistory===undefined;
    historyToggle.checked = desktop?preferHistory:Boolean(historyIdentity);
    historyToggle.disabled = previewHistory === undefined || running || savingChoice;
    historyDetails.hidden = !historyIdentity;
    const noHistory=selectedTemplate()?.acceptsHistory===false;
    $("[data-history-note]").textContent = noHistory && (!desktop||preferHistory) ? strings.noTemplateHistory :
      desktop?(preferHistory&&!historyIdentity?strings.historyUnavailable:""):historyIdentity?strings.historyCount(selectedHistory().length):"";
    if(desktop){
      const value=selectedTemplate();
      $("[data-selected-template]").textContent=value&&templateId?localizedName(value,language):templateId?strings.loadingTemplates:strings.followDefault;
      templateButton.setAttribute("aria-label",strings.rewriteTemplate+" · "+$("[data-selected-template]").textContent);
      templateButton.setAttribute("aria-expanded",String(!$("[data-template-list]").hidden));
      historyDetails.hidden=!preferHistory||!historyIdentity||noHistory;
      $("[data-confirm-history]").hidden=!awaitingHistory||!preferHistory||noHistory;
      $("[data-confirm-history]").disabled=running||savingChoice;
      for(const radio of $("[data-catalog]").querySelectorAll("input"))radio.disabled=running||savingChoice;
    }
    for (const name of ["history", "templates", "result", "request"]) {
      if(desktop && (name==="history"||name==="templates"))continue;
      $(`[data-menu="${name}"]`).hidden = menu !== name;
      action(name).setAttribute("aria-expanded", String(menu === name));
    }
    const bar = $(".pe-result-bar");
    const quietSuccess=["replaced","restored","unchanged","noTemplateHistory"].includes(status);
    const hasNotice=Boolean(result||lastAudit||(status&&status!=="working"&&status!=="applying"));
    bar.hidden=menu==="request" || (desktop && awaitingHistory && ["reviewHistory","historyChanged"].includes(status)) || !hasNotice || noticeMode==="hidden" ||
      (noticeMode==="auto" && quietSuccess && !successPopup);
    workbench.resultActions(Boolean(restore)&&!running,Boolean(result||lastAudit)&&!running);
    const message = strings[status] || "";
    $(".pe-result-bar .pe-status").textContent = message;
    const announcement = $('[role="status"]');
    if (announcement.textContent !== message) announcement.textContent = message;
    action("result").hidden = !result;
    action("result").textContent = strings.lookBeforeAfter;
    action("copy").hidden = !result?.copyable;
    undo.hidden = !restore;
    undo.disabled = running;
    action("dismiss").hidden = running;
    if (result) {
      $("[data-before]").value = result.before;
      $("[data-after]").value = result.after;
    } else {
      $("[data-before]").value = $("[data-after]").value = "";
    }
    renderAudit(running);
    dock.schedule();
  }

  function renderCatalog() {
    const rows = $("[data-catalog]");
    rows.replaceChildren();
    $("[data-catalog-error]").textContent = catalogError ? strings[catalogError] ?? strings.loadError : "";
    if (!catalog) return;
    for (const item of [{ id: "", name: strings.followDefault }, ...catalog.templates]) {
      const label = doc.createElement("label");
      label.className = "pe-toggle pe-template-option";
      const input = doc.createElement("input");
      input.type = "radio";
      input.name = "pe-current-template";
      input.value = item.id;
      input.checked = item.id === (templateId ?? "");
      label.append(input, doc.createTextNode(localizedName(item, language)));
      rows.append(label);
    }
  }

  async function refreshCatalog() {
    const sequence = ++catalogSequence;
    catalogError = "";
    try {
      const reply = await api.backend.invoke("getWorkspace", { catalog: true });
      if (signal.aborted || sequence !== catalogSequence) return;
      if (!reply.ok) throw new Error(reply.error);
      catalog = reply.workspace;
      if(desktop && templateId && !savingChoice && !catalog.templates.some(t=>t.id===templateId)){
        const missingId=templateId;templateId=undefined;requestView=undefined;
        void saveChoice("lastEnhanceTemplateId","",missingId);
      }
    } catch (error) {
      if (signal.aborted || sequence !== catalogSequence) return;
      catalog = undefined;
      catalogError = error.message === "configError" ? "configError" : "loadError";
    }
    renderCatalog();
    render();
  }

  function renderHistory() {
    const scrollTop = historyRows.scrollTop;
    historyRows.replaceChildren();
    if (!historySnapshot?.length) {
      const empty = doc.createElement("p");
      empty.textContent = strings.historyNone;
      historyRows.append(empty);
      return;
    }
    historySnapshot.forEach((item, index) => {
      const row = doc.createElement("label");
      row.className = "pe-history-row";
      const box = doc.createElement("input");
      box.type = "checkbox";
      box.dataset.historyIndex = String(index);
      box.checked = !excluded.has(item.key);
      const label = doc.createElement("strong");
      label.textContent = (item.role === "user" ? strings.contextUser : strings.contextAssistant) +
        (item.sourceText === undefined ? "" : ` · ${strings.historyTruncated}`);
      const text = doc.createElement("p");
      text.textContent = item.text;
      row.append(box, label, text);
      historyRows.append(row);
    });
    historyRows.scrollTop = scrollTop;
  }

  function setHistory(editor, recent = readScopedContext(editor, hostTarget)) {
    const previous = historySnapshot;
    historySnapshot = recent.ok ? recent.items : [];
    // An exclusion also sticks when the Host re-renders the same original message.
    const excludedMessages = previous?.filter((item) => excluded.has(item.key)) ?? [];
    for (const message of excludedMessages) {
      const matching = historySnapshot.filter((item) => item.role === message.role &&
        (item.sourceText ?? item.text) === (message.sourceText ?? message.text));
      for (const item of matching) excluded.add(item.key);
    }
    renderHistory();
  }

  function snapshotMatches(editor, recent = readScopedContext(editor, hostTarget)) {
    const items = recent.ok ? recent.items : [];
    return items.length === historySnapshot.length && items.every((item, index) =>
      item.key === historySnapshot[index].key && item.text === historySnapshot[index].text) &&
      sameMessages(historyIdentity.container, historySnapshot, historyIdentity.sessionId);
  }

  function openHistory(editor) {
    setHistory(editor);
    historyReviewed = true;
    if(desktop){workbench.open("settings");awaitingHistory=true;}else menu="history";
    historyDetails.open = true;
  }

  function clearHistory() {
    awaitingHistory=false;
    historyIdentity = undefined;
    historySnapshot = undefined;
    historyReviewed = false;
    excluded.clear();
    historyDetails.open = false;
    renderHistory();
  }

  function forgetRestore() {
    parkedRestores.delete(restoreKey(currentBoundary));
    restore = undefined;
  }

  function restoreKey(at){
    return desktop && at?.session && !at.session.startsWith("draft-") && at.session!=="new"
      ? JSON.stringify([at.url,at.session]) : null;
  }
  function switchRestore(target){
    const oldKey=restoreKey(restore?.origin);
    if(oldKey && restore.identity?.ok){
      parkedRestores.delete(oldKey);parkedRestores.set(oldKey,restore);
      if(parkedRestores.size>8)parkedRestores.delete(parkedRestores.keys().next().value);
    }
    restore=undefined;
    clearTimeout(resumeTimer);
    resumeRestore(target,0);
  }
  function resumeRestore(target,attempt){
    if(signal.aborted||restore||!sameBoundary(target,boundary(getEditor())))return;
    const key=restoreKey(target),saved=parkedRestores.get(key),editor=target.editor;
    if(!saved||!editor)return;
    const identity=inspectIdentity(editor,hostTarget);
    const draft=readDraft(editor,hostTarget);
    if(!identity.ok || (!draft && draft!==saved.after)){
      if(attempt<4)resumeTimer=setTimeout(()=>resumeRestore(target,attempt+1),80*2**attempt);
      return;
    }
    if(identity.sessionId!==saved.identity.sessionId)return;
    parkedRestores.delete(key);
    if(draft!==saved.after || !referencesIntact(editor,saved.locks))return;
    if(saved.changes?.some(c=>!editor.contains(c.node)||c.node.data!==c.raw))return;
    restore={...saved,editor,origin:target,identity};
    if(attempt)render();
  }

  function boundary(editor) {
    const rootSelector = hostTarget === "desktop" ? "[data-codex-composer-root],form[data-chatgpt-composer]" : '[data-cx-region="conversation"]';
    const container = editor?.closest(rootSelector);
    const session = hostTarget === "desktop"
      ? container?.querySelector("[data-above-composer-conversation-id]")?.getAttribute("data-above-composer-conversation-id")
      : editor?.closest("[data-conversation-session]")?.getAttribute("data-conversation-session");
    return { editor, container, session, url: doc.location.href };
  }

  function sameBoundary(a, b) {
    return a?.editor === b.editor && a?.container === b.container && a?.session === b.session && a?.url === b.url;
  }

  function syncVisibility() {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    const editor = getEditor();
    const before = currentBoundary;
    currentBoundary = boundary(editor);
    workbench.sync();
    action("insert-prompt").hidden = hostTarget!=="desktop" || !editor?.closest("form[data-chatgpt-composer],[data-codex-composer-root]");
    widget.hidden = !editor && hostTarget !== "desktop";
      historyButton.hidden = !editor;
      templateButton.hidden = !desktop&&!editor;
    if (before && !sameBoundary(before, currentBoundary)) {
      run?.controller.abort();
      run = undefined;
      if(!desktop)templateId = undefined;
      menu = status = "";
      result = undefined;
      requestView = lastAudit = undefined;
      clearHistory();
      switchRestore(currentBoundary);
      noticeMode="auto";
      render();
    } else if (historyIdentity && !identityHolds(editor, hostTarget, historyIdentity)) {
      clearHistory();
      render();
    }
    dock.schedule();
  }

  function queueVisibility() {
    if (!frame) frame = view.requestAnimationFrame(syncVisibility);
  }

  const visibility = new view.MutationObserver(queueVisibility);
  visibility.observe(doc.body, { subtree: true, childList: true, attributes: true,
    attributeFilter: ["contenteditable", "hidden", "aria-hidden", "aria-disabled", "inert", "data-conversation-session", "data-above-composer-conversation-id", "data-chatgpt-conversation-selection-target", "data-chatgpt-composer", "data-chatgpt-conversation-turn-id", "data-response-annotation-conversation", "data-chatgpt-selection-conversation-id", "data-thread-find-target"] });
  doc.addEventListener("focusin", (event) => {
    if (eligible(event.target, hostTarget)) lastFocused = event.target;
    queueVisibility();
  }, { capture: true, signal });
  view.addEventListener("resize", queueVisibility, listen);
  doc.addEventListener("compositionstart", (event) => composing.add(event.target), { capture: true, signal });
  doc.addEventListener("compositionend", (event) => composing.delete(event.target), { capture: true, signal });
  doc.addEventListener("pointerdown", (event) => {
    if (menu && !event.composedPath().includes(widget) && !(optionsRoot&&event.composedPath().includes(optionsRoot))) {
      menu = "";
      render();
    }
  }, { capture: true, signal });
  widget.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !menu) return;
    event.stopPropagation();
    const trigger = menu === "request" && requestView?.kind === "preview" ? templateButton : action(menu);
    menu = "";
    render();
    (trigger.getClientRects().length?trigger:workbench.launcher).focus();
  }, listen);

  historyButton.addEventListener("click", () => {
    if(desktop)workbench.close();
    syncVisibility();
    if (widget.hidden) return;
    menu = menu === "history" ? "" : "history";
    if (menu && historyIdentity && !historySnapshot) setHistory(getEditor());
    if (menu) void refreshCatalog();
    render();
    if(menu && desktop)historyToggle.focus();
  }, listen);
  templateButton.addEventListener("click", () => {
    if(desktop){
      const list=$("[data-template-list]");list.hidden=!list.hidden;
      if(!list.hidden)void refreshCatalog();
      render();return;
    }
    syncVisibility();
    if (widget.hidden) return;
    menu = menu === "templates" ? "" : "templates";
    if (menu) void refreshCatalog();
    render();
    if(menu && desktop)action("insert-prompt").focus();
  }, listen);
  $("[data-catalog]").addEventListener("change", (event) => {
    if(!event.target.matches('input[type="radio"]'))return;
    templateId = event.target.value || undefined;
    requestView = undefined;
    status = "";
    if(desktop){
      $("[data-template-list]").hidden=true;
      templateButton.focus({preventScroll:true});
      awaitingHistory=false;
      void saveChoice("lastEnhanceTemplateId",templateId||"");
      menu="";render();return;
    }
    menu = "";
    render();
    if (!menu) (desktop?workbench.launcher:templateButton).focus();
  }, listen);
  historyDetails.addEventListener("toggle", () => {
    if (!historyDetails.open || !historyIdentity) return;
    if (!historySnapshot || !snapshotMatches(getEditor())) setHistory(getEditor());
    historyReviewed = true;
    render();
  }, listen);
  historyToggle.addEventListener("change", () => {
    const enabled=historyToggle.checked;
    const editor = getEditor();
    clearHistory();
    if(desktop){preferHistory=enabled;void saveChoice("useRecentChatHistory",enabled);}
    if (enabled) {
      const identity = inspectIdentity(editor, hostTarget);
      if (identity.ok) {
        historyIdentity = identity;
        setHistory(editor);
      } else status = "historyUnavailable";
    }
    render();
  }, listen);
  function bindPreferredHistory(editor){
    if(!desktop || !preferHistory)return;
    if(historyIdentity && identityHolds(editor,hostTarget,historyIdentity))return;
    clearHistory();
    const identity=inspectIdentity(editor,hostTarget);
    if(identity.ok)historyIdentity=identity;
  }
  if(desktop){
    optionsRoot.addEventListener("pe-options-open",()=>{
      $("[data-template-list]").hidden=true;
      bindPreferredHistory(getEditor());
      void refreshCatalog();render();
    },listen);
    optionsRoot.addEventListener("keydown",e=>{
      if(e.key==="Escape" && !$("[data-template-list]").hidden){
        e.stopPropagation();$("[data-template-list]").hidden=true;render();templateButton.focus();
      }
    },listen);
    $("[data-confirm-history]").addEventListener("click",enhanceDraft,listen);
    action("preview-request").addEventListener("click",()=>workbench.close(),listen);
  }
  historyRows.addEventListener("change", (event) => {
    const item = historySnapshot?.[Number(event.target.dataset.historyIndex)];
    if (!item || !historyIdentity) return;
    if (event.target.checked) excluded.delete(item.key);
    else excluded.add(item.key);
    historyReviewed = true;
    render();
  }, listen);

  function show(next) {
    status = next;
    noticeMode="auto";
    render();
  }

  async function runEnhancement(mode = "send") {
    const previousRun = run;
    syncVisibility();
    if (previousRun && !run) return;
    if (run && !run.applying) {
      run.controller.abort();
      run = undefined;
      requestView = undefined;
      if (menu === "request") menu = "";
      show("cancelled");
      return;
    }
    if (run || undoing || (desktop && (savingChoice||previewHistory===undefined))) return;
    const previewOnly = mode === "preview";
    const reviewed = mode === "confirmed" ? requestView : undefined;
    if (mode === "confirmed" && (!reviewed?.audit || reviewed.stale)) return;
    const editor = getEditor();
    if (!editor && hostTarget==="desktop") return workbench.open("manual");
    if (!editor) return show("missing");
    const original = readDraft(editor, hostTarget);
    if (!original.trim()) return show("missing");
    if (composing.has(editor)) return show("composing");
    const plan = readReferencePlan(editor, original, language);
    if (plan.kind === "rich" && !plan.segments.length) return show("noEditableText");
    if (original.length > MAX_DRAFT_LENGTH || plan.request.length > MAX_DRAFT_LENGTH) return show("invalidDraft");
    const identity = inspectIdentity(editor, hostTarget);
    bindPreferredHistory(editor);
    const origin = boundary(editor);
    let selected = templateId;
    const preview = previewHistory;
    const operation = { controller: new AbortController(), applying: false };
    run = operation;
    const runSignal = operation.controller.signal;
    const snapshot = captureDraft(editor, hostTarget, runSignal);
    const isCurrent = () => run === operation && !signal.aborted && !runSignal.aborted;
    const stillHere = () => isCurrent() && sameBoundary(origin, boundary(getEditor())) &&
      (identity.source === "chatgpt" || identityHolds(editor, hostTarget, identity));
    let held;
    let usedHistory = false;
    let historyOmitted = false;
    const sameView = () => stillHere() && !composing.has(editor) && referencesIntact(editor, plan.locks) &&
      (!usedHistory || (identityHolds(editor, hostTarget, identity) &&
        sameMessages(identity.container, held, identity.sessionId)));
    const canApply = () => snapshot.unchanged() && sameView();
    if (previewOnly) {
      requestView = { kind: "preview", message: "正在生成请求预览…" };
      menu = "request";
      render();
    } else {
      menu = "";
      show("working");
    }
    try {
      const useHistory=historyIdentity && identity.ok && historyIdentity.editor===editor && identityHolds(editor,hostTarget,historyIdentity);
      if(useHistory || (desktop && selected)){
        const reply = await api.backend.invoke("getWorkspace", { catalog: true });
        if (!stillHere()) return;
        if (!reply.ok) return show(reply.error);
        catalog = reply.workspace;
        if(desktop && selected && !catalog.templates.some(item=>item.id===selected)){
          selected=undefined;
          if(templateId && !catalog.templates.some(item=>item.id===templateId)){
            const missingId=templateId;templateId=undefined;void saveChoice("lastEnhanceTemplateId","",missingId);
          }
          if(previewOnly||reviewed)return show("templateMissing");
        }
      }
      const template=selected?{kind:"saved",id:selected}:{kind:"default"};
      // Reload ownership after the catalog request. Never send a saved
      // selection whose transcript has become ambiguous during the wait.
      const chatHistory = identity.source === "chatgpt" && preferHistory
        ? (useHistory && historyIdentity && identityHolds(editor, hostTarget, identity)
          ? readScopedContext(editor, hostTarget) : { ok: false, reason: "unrecognized" })
        : null;
      if(chatHistory && !chatHistory.ok){
        clearHistory();
        if(chatHistory.reason === "unrecognized")workbench.notify(strings.historyOwnershipSkipped);
      } else if(useHistory && historyIdentity){
        const chosen = catalog.templates.find(t=>t.id===(selected??catalog.defaultTemplateId));
        if (!chosen) return show("templateMissing");
        if (!chosen.acceptsHistory) {
          historyOmitted = true;
        } else if ((preview || historyReviewed) && historySnapshot &&
          !snapshotMatches(editor, chatHistory ?? undefined)) {
          openHistory(editor);
          return show("historyChanged");
        } else if (preview && !historyReviewed) {
          openHistory(editor);
          return show("reviewHistory");
        } else {
          if (!historyReviewed || !historySnapshot) setHistory(editor, chatHistory ?? undefined);
          held = selectedHistory();
        }
      }
      awaitingHistory=false;
      if (!canApply()) return show(composing.has(editor) ? "composing" : "draftChanged");
      const evidence = held?.map(({ role, text }) => ({ role, text }));
      if (previewOnly) {
        const response = await api.backend.invoke("previewEnhancement", {
          text: plan.request, template, ...(evidence?.length ? { evidence } : {}),
        });
        if (!stillHere()) return;
        if (!canApply()) {
          requestView = { kind: "preview", message: "草稿已变化，请刷新预览。" };
        } else {
          requestView = response.ok ? { kind: "preview", audit: response.audit } :
            { kind: "preview", message: strings[response.error] || strings.provider };
        }
        return;
      }
      if (!reviewed) forgetRestore();
      result = lastAudit = undefined;
      const response = await requestEnhancement(api, plan.request, runSignal, evidence, template, reviewed?.audit.digest);
      if (!stillHere()) return;
      if (reviewed && response?.error === "previewChanged") {
        requestView = { ...reviewed, stale: true, message: "草稿、历史、模板或模型设置已变化。请刷新预览后再确认。" };
        menu = "request";
        return show("previewChanged");
      }
      if (reviewed) forgetRestore();
      requestView = undefined;
      lastAudit = response?.audit;
      if (!response?.ok || typeof response.text !== "string" || !response.text.trim()) {
        return show(strings[response?.error] ? response.error : "provider");
      }
      usedHistory = Boolean(response.usedHistory && held?.length);
      if (usedHistory && echoesEvidence(response.text)) return show("contextEcho");
      const replacement = plan.decode(response.text);
      if (replacement === null) return show("referenceMismatch");
      if (!desktop && selected && selected === templateId) templateId = undefined;
      if (!canApply()) {
        if (plan.kind === "plain") result = { before: original, after: replacement, copyable: true };
        return show(plan.kind === "plain" ? "changed" : "draftChanged");
      }
      if (plan.kind === "rich" ? !replacement.length : replacement === original) {
        return show(historyOmitted ? "noTemplateHistory" : "unchanged");
      }
      operation.applying = true;
      show("applying");
      if (plan.kind === "rich") {
        const outcome = await rewriteSegments(editor, replacement, hostTarget, runSignal, sameView);
        if (!stillHere()) return;
        if (outcome.inverse.length && sameView()) {
          restore = { editor, changes: outcome.inverse, locks: plan.locks, identity, origin, after:readDraft(editor,hostTarget) };
        }
        if (outcome.complete) {
          result = { before: original, after: readDraft(editor, hostTarget) };
          recordAppliedRewrite(response);
        }
        return show(outcome.complete ? (historyOmitted ? "noTemplateHistory" : "replaced") : "referenceWriteFailed");
      }
      const applied = await writeDraft(editor, replacement, canApply, hostTarget);
      if (!stillHere()) return;
      const updated = readDraft(editor, hostTarget);
      if (applied && updated === replacement && eligible(editor, hostTarget)) {
        restore = { editor, original, after:updated, locks:readReferencePlan(editor,updated,language).locks, identity, origin };
      }
      if (applied && updated === replacement) {
        result = { before: original, after: updated };
        recordAppliedRewrite(response);
        return show(historyOmitted ? "noTemplateHistory" : "replaced");
      }
      result = { before: original, after: replacement, copyable: true };
      show("writeFailed");
    } catch {
      if (isCurrent() && previewOnly) requestView = { kind: "preview", message: strings.provider };
      else if (isCurrent()) show("provider");
    } finally {
      snapshot.dispose();
      if (run === operation) {
        run = undefined;
        if (!signal.aborted) render();
      }
    }
  }

  function enhanceDraft(){
    if(desktop && workbench.launcher.getAttribute("aria-expanded")==="true")workbench.close();
    void runEnhancement(menu === "request" && requestView?.kind === "preview" && !run ? "confirmed" : "send");
  }
  workbench.bindShortcut(render,enhanceDraft);
  enhance.addEventListener("click", () => {if(!run&&!undoing&&workbench.useShortcut(enhance))return;enhanceDraft();},listen);
  action("preview-request").addEventListener("click", () => void runEnhancement("preview"), listen);
  action("refresh-request").addEventListener("click", () => void runEnhancement("preview"), listen);
  action("confirm-request").addEventListener("click", () => void runEnhancement("confirmed"), listen);
  action("close-request").addEventListener("click", () => {
    menu = requestView?.kind === "preview" ? "templates" : "";
    requestView = undefined;
    render();
    (menu ? action("preview-request") : action("request")).focus();
  }, listen);

  async function restoreOriginal(){
    if (!restore || run || undoing) return;
    const entry=restore;
    const { editor, original, after, changes, locks, identity, origin }=entry;
    const sameView = () => !signal.aborted && sameBoundary(origin, boundary(getEditor())) && !composing.has(editor) &&
      referencesIntact(editor, locks) && (identityHolds(editor, hostTarget, identity) ||
        (restoreKey(origin) && identity?.ok && inspectIdentity(editor,hostTarget)?.sessionId===identity.sessionId));
    const canApply = () => sameView() && readDraft(editor,hostTarget)===after;
    if (!canApply()) {
      forgetRestore();
      return show("undoUnavailable");
    }
    undoing = true;
    menu = "";
    render();
    try {
      const applied = changes
        ? (await rewriteSegments(editor, changes, hostTarget, signal, sameView)).complete
        : await writeDraft(editor, original, canApply, hostTarget) && readDraft(editor, hostTarget) === original;
      if(restore===entry && (applied || !canApply()))forgetRestore();
      if (!signal.aborted && sameBoundary(origin, boundary(getEditor()))) show(applied ? "restored" : restore===entry?"undoRetry":"undoUnavailable");
    } catch {
      if (!signal.aborted && sameBoundary(origin, boundary(getEditor()))) show(canApply()?"undoRetry":"undoUnavailable");
    } finally {
      undoing = false;
      if (!signal.aborted) render();
    }
  }
  undo.addEventListener("pointerdown",e=>{if(e.button===0)e.preventDefault();},listen);
  undo.addEventListener("click",restoreOriginal,listen);
  workbench.bindResults(restoreOriginal,()=>{
    noticeMode="open";menu=result?"result":"";
    if(!result&&lastAudit){requestView=undefined;menu="request";}
    render();(menu==="request"?action("close-request"):action("result")).focus();
  });

  action("result").addEventListener("click", () => {
    menu = menu === "result" ? "" : "result";
    render();
  }, listen);
  action("request").addEventListener("click", () => {
    menu = menu === "request" && requestView?.kind !== "preview" ? "" : "request";
    requestView = undefined;
    render();
    if (menu) action("close-request").focus();
  }, listen);
  action("copy").addEventListener("click", async () => {
    const heldResult = result;
    try {
      await view.navigator.clipboard.writeText(heldResult.after);
      if (!signal.aborted && result === heldResult) show("copied");
    } catch {
      if (signal.aborted || result !== heldResult) return;
      $("[data-after]").focus();
      $("[data-after]").select();
      show("selectToCopy");
    }
  }, listen);
  function dismissNotice(){
    if(run||undoing)return;
    menu="";noticeMode="hidden";
    render();
  }
  action("dismiss").addEventListener("click",dismissNotice,listen);
  doc.addEventListener("dblclick",e=>{
    if(!desktop || $(".pe-result-bar").hidden || e.composedPath().includes(root))return;
    dismissNotice();
  },{capture:true,signal});

  const unsubscribe = api.onLocaleChange((locale) => {
    language = locale;
    strings = stringsFor(locale);
    renderCatalog();
    renderHistory();
    render();
  });
  let watchedPreference = false;
  let lastSettings={};
  function applyChoices(settings){
    lastSettings=settings;
    if(!desktop)return;
    const next=typeof settings.lastEnhanceTemplateId==="string"?settings.lastEnhanceTemplateId:"";
    if((templateId||"")!==next){templateId=next||undefined;requestView=undefined;renderCatalog();}
    const enabled=settings.useRecentChatHistory===true;
    if(preferHistory!==enabled){preferHistory=enabled;clearHistory();bindPreferredHistory(getEditor());}
  }
  async function saveChoice(key,value,expected){
    if(!desktop||savingChoice)return;
    savingChoice=true;prefSequence++;
    const note=$("[data-option-status]");note.hidden=true;
    const write=async()=>{
      const current=await api.storage.get();
      if(expected!==undefined && current[key]!==expected){applyChoices(current);return;}
      await api.storage.set({...current,[key]:value});
    };
    try{
      if(view.navigator.locks)await view.navigator.locks.request("codexhost-prompt-enhancer.options",write);
      else await write();
    }catch{
      if(!signal.aborted){
        try{applyChoices(await api.storage.get());}catch{applyChoices(lastSettings);}
        note.textContent=strings.optionSaveFailed;note.hidden=false;
      }
    }finally{savingChoice=false;if(!signal.aborted)render();}
  }
  let prefSequence=0;
  const unsubscribeStorage = api.storage.onChange((settings) => {
    prefSequence++;
    watchedPreference = true;
    applyChoices(settings);
    previewHistory = settings.previewHistory === true;
    successPopup=!desktop||settings.showEnhanceSuccess===true;
    if (!signal.aborted) render();
  });
  async function readChoicesOnReturn(){
    if(!desktop || signal.aborted || savingChoice || doc.hidden)return;
    const ticket=++prefSequence;
    try{
      const settings=await api.storage.get();
      if(signal.aborted||savingChoice||ticket!==prefSequence)return;
      applyChoices(settings);render();
    }catch{ /* Keep the last confirmed preferences if the Host is resuming. */ }
  }
  view.addEventListener("focus",readChoicesOnReturn,listen);
  doc.addEventListener("visibilitychange",readChoicesOnReturn,listen);
  void api.storage.get().then((settings) => {
    if (signal.aborted || watchedPreference) return;
    applyChoices(settings);
    previewHistory = settings.previewHistory === true;
    successPopup=!desktop||settings.showEnhanceSuccess===true;
    render();
  }).catch(() => {
    if (signal.aborted || watchedPreference) return;
    previewHistory = true;
    render();
  });
  function dispose() {
    if (signal.aborted) return;
    run?.controller.abort();
    controller.abort();
    visibility.disconnect();
    if (frame) view.cancelAnimationFrame(frame);
    forgetRestore();
    parkedRestores.clear();
    clearTimeout(resumeTimer);
    api.signal.removeEventListener("abort", dispose);
    unsubscribe();
    unsubscribeStorage();
    widget.remove();
  }
  api.signal.addEventListener("abort", dispose, { once: true });
  if (api.signal.aborted) dispose();
  else {
    syncVisibility();
    render();
  }
  return dispose;
}
