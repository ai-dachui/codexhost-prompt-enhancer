import { echoesEvidence, identityHolds, inspectIdentity, readScopedContext, sameMessages } from "../shared/context.mjs";
import { activeDraft, captureDraft, eligible, readDraft, rewriteSegments, writeDraft } from "../shared/draft.mjs";
import { readReferencePlan, referencesIntact } from "../shared/references.mjs";
import { installDock } from "../shared/dock.mjs";
import { requestEnhancement } from "../shared/enhance.mjs";
import { stringsFor, translate, localizedName } from "../shared/locale.mjs";
import { MAX_DRAFT_LENGTH } from "../shared/settings.mjs";

export function mount(root, api) {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const hostTarget = api.hostTarget;
  const widget = doc.createElement("section");
  widget.className = "pe pe-widget";
  widget.innerHTML = `
    <p class="pe-visually-hidden" role="status" aria-live="polite"></p>
    <div class="pe-panel" data-menu="history" hidden>
      <label class="pe-toggle"><span data-text="context"></span><input type="checkbox" data-action="context"></label>
      <small data-history-note></small>
      <details><summary data-text="chooseMessages"></summary><div class="pe-history-scroll" tabindex="0"></div></details>
    </div>
    <div class="pe-panel pe-template-menu" data-menu="templates" hidden>
      <strong data-text="chooseTemplate"></strong><div data-catalog></div><small data-catalog-error></small>
    </div>
    <div class="pe-panel pe-result" data-menu="result" hidden>
      <label><span data-text="originalDraft"></span><textarea data-before rows="3" readonly></textarea></label>
      <label><span data-text="enhancedDraft"></span><textarea data-after rows="3" readonly></textarea></label>
      <button type="button" data-action="copy" data-text="copy"></button>
    </div>
    <div class="pe-result-bar" hidden>
      <p class="pe-status"></p>
      <button type="button" data-action="result" data-text="lookBeforeAfter" aria-expanded="false" hidden></button>
      <button type="button" data-action="undo" data-text="undo" hidden></button>
      <button type="button" data-action="dismiss" data-text="close" hidden></button>
    </div>
    <div class="pe-toolbar">
      <button type="button" class="pe-edge-action pe-history-trigger" data-action="history" aria-expanded="false"><span class="pe-clock" aria-hidden="true"></span></button>
      <button type="button" class="pe-trigger" data-action="enhance">
        <span class="pe-spark" aria-hidden="true">✦</span><span class="pe-trigger-label"></span>
      </button>
      <button type="button" class="pe-edge-action pe-template-trigger" data-action="templates" aria-expanded="false"><span aria-hidden="true">⌄</span></button>
    </div>`;
  root.append(widget);
  const $ = (selector) => widget.querySelector(selector);
  const action = (name) => $(`[data-action="${name}"]`);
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
  let restore;
  let templateId;
  let catalog;
  let catalogError = "";
  let catalogSequence = 0;
  let previewHistory;
  let historyIdentity;
  let historySnapshot;
  let historyReviewed = false;
  const excluded = new Set();

  const getEditor = () => activeDraft(doc, hostTarget, lastFocused);
  const dock = installDock(widget, enhance, signal, hostTarget, getEditor);
  const selectedTemplate = () => catalog?.templates.find((template) => template.id === (templateId ?? catalog.defaultTemplateId));
  const selectedHistory = () => (historySnapshot ?? []).filter((item) => !excluded.has(item.key));

  function render() {
    translate(widget, strings);
    const running = Boolean(run || undoing);
    const working = Boolean(run && !run.applying);
    enhance.disabled = Boolean(run?.applying || undoing);
    enhance.querySelector(".pe-trigger-label").textContent = working ? strings.cancelEnhance : run ? strings.applying : strings.enhance;
    enhance.setAttribute("aria-busy", String(Boolean(run)));
    toolbar.toggleAttribute("data-working", Boolean(run));
    historyButton.title = strings.context;
    templateButton.title = templateId && selectedTemplate() ? localizedName(selectedTemplate(), language) : strings.chooseTemplate;
    historyButton.setAttribute("aria-label", strings.context);
    templateButton.setAttribute("aria-label", strings.chooseTemplate);
    historyButton.toggleAttribute("data-active", Boolean(historyIdentity));
    templateButton.toggleAttribute("data-active", Boolean(templateId));
    historyButton.disabled = templateButton.disabled = running;
    historyToggle.checked = Boolean(historyIdentity);
    historyToggle.disabled = previewHistory === undefined || running;
    historyDetails.hidden = !historyIdentity;
    $("[data-history-note]").textContent = selectedTemplate()?.acceptsHistory === false ? strings.noTemplateHistory :
      historyIdentity ? strings.historyCount(selectedHistory().length) : "";
    for (const name of ["history", "templates", "result"]) {
      $(`[data-menu="${name}"]`).hidden = menu !== name;
      action(name).setAttribute("aria-expanded", String(menu === name));
    }
    const bar = $(".pe-result-bar");
    bar.hidden = !result && (!status || status === "working" || status === "applying");
    const message = strings[status] || "";
    $(".pe-result-bar .pe-status").textContent = message;
    const announcement = $('[role="status"]');
    if (announcement.textContent !== message) announcement.textContent = message;
    action("result").hidden = !result;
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

  function setHistory(editor) {
    const recent = readScopedContext(editor, hostTarget);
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

  function snapshotMatches(editor) {
    const recent = readScopedContext(editor, hostTarget);
    const items = recent.ok ? recent.items : [];
    return items.length === historySnapshot.length && items.every((item, index) =>
      item.key === historySnapshot[index].key && item.text === historySnapshot[index].text) &&
      sameMessages(historyIdentity.container, historySnapshot);
  }

  function openHistory(editor) {
    setHistory(editor);
    historyReviewed = true;
    menu = "history";
    historyDetails.open = true;
  }

  function clearHistory() {
    historyIdentity = undefined;
    historySnapshot = undefined;
    historyReviewed = false;
    excluded.clear();
    historyDetails.open = false;
    renderHistory();
  }

  function forgetRestore() {
    restore?.snapshot.dispose();
    restore = undefined;
  }

  function boundary(editor) {
    const rootSelector = hostTarget === "desktop" ? "[data-codex-composer-root]" : '[data-cx-region="conversation"]';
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
    widget.hidden = !editor;
    if (before && !sameBoundary(before, currentBoundary)) {
      run?.controller.abort();
      run = undefined;
      templateId = undefined;
      menu = status = "";
      result = undefined;
      clearHistory();
      forgetRestore();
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
    attributeFilter: ["contenteditable", "hidden", "aria-hidden", "aria-disabled", "inert", "data-conversation-session", "data-above-composer-conversation-id"] });
  doc.addEventListener("focusin", (event) => {
    if (eligible(event.target, hostTarget)) lastFocused = event.target;
    queueVisibility();
  }, { capture: true, signal });
  view.addEventListener("resize", queueVisibility, listen);
  doc.addEventListener("compositionstart", (event) => composing.add(event.target), { capture: true, signal });
  doc.addEventListener("compositionend", (event) => composing.delete(event.target), { capture: true, signal });
  doc.addEventListener("pointerdown", (event) => {
    if (menu && !event.composedPath().includes(widget)) {
      menu = "";
      render();
    }
  }, { capture: true, signal });
  widget.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !menu) return;
    event.stopPropagation();
    const trigger = action(menu);
    menu = "";
    render();
    trigger.focus();
  }, listen);

  historyButton.addEventListener("click", () => {
    syncVisibility();
    if (widget.hidden) return;
    menu = menu === "history" ? "" : "history";
    if (menu && historyIdentity && !historySnapshot) setHistory(getEditor());
    if (menu) void refreshCatalog();
    render();
  }, listen);
  templateButton.addEventListener("click", () => {
    syncVisibility();
    if (widget.hidden) return;
    menu = menu === "templates" ? "" : "templates";
    if (menu) void refreshCatalog();
    render();
  }, listen);
  $("[data-catalog]").addEventListener("change", (event) => {
    templateId = event.target.value || undefined;
    menu = status = "";
    render();
    templateButton.focus();
  }, listen);
  historyDetails.addEventListener("toggle", () => {
    if (!historyDetails.open || !historyIdentity) return;
    if (!historySnapshot || !snapshotMatches(getEditor())) setHistory(getEditor());
    historyReviewed = true;
    render();
  }, listen);
  historyToggle.addEventListener("change", () => {
    const editor = getEditor();
    clearHistory();
    if (historyToggle.checked) {
      const identity = inspectIdentity(editor, hostTarget);
      if (identity.ok) {
        historyIdentity = identity;
        setHistory(editor);
      } else status = "historyUnavailable";
    }
    render();
  }, listen);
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
    render();
  }

  enhance.addEventListener("click", async () => {
    const previousRun = run;
    syncVisibility();
    if (previousRun && !run) return;
    if (run && !run.applying) {
      run.controller.abort();
      run = undefined;
      show("cancelled");
      return;
    }
    if (run || undoing) return;
    const editor = getEditor();
    if (!editor) return show("missing");
    const original = readDraft(editor, hostTarget);
    if (!original.trim()) return show("missing");
    if (composing.has(editor)) return show("composing");
    const plan = readReferencePlan(editor, original, language);
    if (plan.kind === "rich" && !plan.segments.length) return show("noEditableText");
    if (original.length > MAX_DRAFT_LENGTH || plan.request.length > MAX_DRAFT_LENGTH) return show("invalidDraft");
    const identity = inspectIdentity(editor, hostTarget);
    const origin = boundary(editor);
    const selected = templateId;
    const template = selected ? { kind: "saved", id: selected } : { kind: "default" };
    const preview = previewHistory;
    const operation = { controller: new AbortController(), applying: false };
    run = operation;
    const runSignal = operation.controller.signal;
    const snapshot = captureDraft(editor, hostTarget, runSignal);
    const isCurrent = () => run === operation && !signal.aborted && !runSignal.aborted;
    const stillHere = () => isCurrent() && sameBoundary(origin, boundary(getEditor())) && identityHolds(editor, hostTarget, identity);
    let held;
    let usedHistory = false;
    let historyOmitted = false;
    const sameView = () => stillHere() && !composing.has(editor) && referencesIntact(editor, plan.locks) &&
      (!usedHistory || sameMessages(identity.container, held));
    const canApply = () => snapshot.unchanged() && sameView();
    menu = "";
    show("working");
    try {
      if (historyIdentity && identity.ok && historyIdentity.editor === editor && identityHolds(editor, hostTarget, historyIdentity)) {
        const reply = await api.backend.invoke("getWorkspace", { catalog: true });
        if (!stillHere()) return;
        if (!reply.ok) return show(reply.error);
        catalog = reply.workspace;
        const chosen = selectedTemplate();
        if (!chosen) return show("templateMissing");
        if (!chosen.acceptsHistory) {
          historyOmitted = true;
        } else if ((preview || historyReviewed) && (!historySnapshot || !snapshotMatches(editor))) {
          openHistory(editor);
          return show("historyChanged");
        } else if (preview && !historyReviewed) {
          openHistory(editor);
          return show("reviewHistory");
        } else {
          if (!historyReviewed) setHistory(editor);
          held = selectedHistory();
        }
      }
      if (!canApply()) return show(composing.has(editor) ? "composing" : "draftChanged");
      forgetRestore();
      result = undefined;
      const evidence = held?.map(({ role, text }) => ({ role, text }));
      const response = await requestEnhancement(api, plan.request, runSignal, evidence, template);
      if (!stillHere()) return;
      if (!response?.ok || typeof response.text !== "string" || !response.text.trim()) {
        return show(strings[response?.error] ? response.error : "provider");
      }
      usedHistory = Boolean(response.usedHistory && held?.length);
      if (usedHistory && echoesEvidence(response.text)) return show("contextEcho");
      const replacement = plan.decode(response.text);
      if (replacement === null) return show("referenceMismatch");
      if (selected && selected === templateId) templateId = undefined;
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
          restore = { editor, changes: outcome.inverse, locks: plan.locks, identity, origin, snapshot: captureDraft(editor, hostTarget, signal) };
        }
        if (outcome.complete) result = { before: original, after: readDraft(editor, hostTarget) };
        return show(outcome.complete ? (historyOmitted ? "noTemplateHistory" : "replaced") : "referenceWriteFailed");
      }
      const applied = await writeDraft(editor, replacement, canApply, hostTarget);
      if (!stillHere()) return;
      const updated = readDraft(editor, hostTarget);
      if (applied && updated === replacement && eligible(editor, hostTarget)) {
        restore = { editor, original, locks: readReferencePlan(editor, updated, language).locks, identity, origin,
          snapshot: captureDraft(editor, hostTarget, signal) };
      }
      if (applied && updated === replacement) {
        result = { before: original, after: updated };
        return show(historyOmitted ? "noTemplateHistory" : "replaced");
      }
      result = { before: original, after: replacement, copyable: true };
      show("writeFailed");
    } catch {
      if (isCurrent()) show("provider");
    } finally {
      snapshot.dispose();
      if (run === operation) {
        run = undefined;
        if (!signal.aborted) render();
      }
    }
  }, listen);

  undo.addEventListener("click", async () => {
    if (!restore || run || undoing) return;
    const { editor, original, snapshot, changes, locks, identity, origin } = restore;
    const sameView = () => !signal.aborted && sameBoundary(origin, boundary(getEditor())) && !composing.has(editor) &&
      referencesIntact(editor, locks) && identityHolds(editor, hostTarget, identity);
    const canApply = () => snapshot.unchanged() && sameView();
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
      if (!signal.aborted && sameBoundary(origin, boundary(getEditor()))) show(applied ? "restored" : "undoUnavailable");
    } catch {
      if (!signal.aborted && sameBoundary(origin, boundary(getEditor()))) show("undoUnavailable");
    } finally {
      forgetRestore();
      undoing = false;
      if (!signal.aborted) render();
    }
  }, listen);

  action("result").addEventListener("click", () => {
    menu = menu === "result" ? "" : "result";
    render();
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
  action("dismiss").addEventListener("click", () => {
    menu = status = "";
    result = undefined;
    forgetRestore();
    render();
  }, listen);

  const unsubscribe = api.onLocaleChange((locale) => {
    language = locale;
    strings = stringsFor(locale);
    renderCatalog();
    renderHistory();
    render();
  });
  let watchedPreference = false;
  const unsubscribeStorage = api.storage.onChange((settings) => {
    watchedPreference = true;
    previewHistory = settings.previewHistory === true;
    if (!signal.aborted) render();
  });
  void api.storage.get().then((settings) => {
    if (signal.aborted || watchedPreference) return;
    previewHistory = settings.previewHistory === true;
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
