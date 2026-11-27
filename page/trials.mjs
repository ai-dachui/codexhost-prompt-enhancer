import { runJob } from "../shared/enhance.mjs";
import { localizedName, translate } from "../shared/locale.mjs";
import { MAX_DRAFT_LENGTH } from "../shared/settings.mjs";
import { validDraft } from "../shared/templates.mjs";

function option(document, value, text) {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = text;
  return node;
}

export function mountTrials(panel, api, app) {
  panel.innerHTML = `
    <h3 data-text="trials"></h3>
    <div class="pe-fields">
      <label><span data-text="samples"></span><select data-sample></select></label>
      <label><span data-text="trialTemplate"></span><select data-trial-template></select></label>
    </div>
    <label><span data-text="draft"></span><textarea data-draft rows="6"></textarea></label>
    <details class="pe-fold" data-manage-sample>
      <summary data-text="saveSample"></summary>
      <label><span data-text="sampleTitle"></span><input data-sample-title maxlength="80"></label>
      <div class="pe-actions"><button type="button" data-text="saveSample" data-save-sample></button></div>
    </details>
    <button type="button" data-text="deleteSample" data-delete-sample hidden></button>
    <label class="pe-toggle"><input type="checkbox" data-fixture><span data-text="fixtureHistory"></span></label>
    <div class="pe-actions"><button type="button" class="pe-primary" data-text="runTrial" data-run-trial></button></div>
    <div data-single>
      <details class="pe-fold" data-preview>
        <summary data-text="previewRequest"></summary>
        <button type="button" data-text="refreshPreview" data-refresh-preview></button>
        <pre data-payload></pre>
      </details>
      <details class="pe-fold" data-trial-result hidden>
        <summary data-text="result"></summary>
        <div class="pe-columns" data-diff></div>
        <button type="button" data-compare data-text="compareAnswers"></button>
        <small data-stale></small>
        <p class="pe-status" role="status" data-compare-status></p>
        <div class="pe-columns" data-answers></div>
      </details>
    </div>
    <details class="pe-fold" data-batch>
      <summary data-text="batch"></summary>
      <div class="pe-batch-selection">
        <fieldset><legend data-text="samples"></legend>
          <div class="pe-actions"><button type="button" data-text="selectAll" data-all></button><button type="button" data-text="clearSelection" data-none></button></div>
          <div class="pe-batch-checks" data-batch-samples></div>
        </fieldset>
        <fieldset><legend data-text="batchTemplates"></legend><div class="pe-batch-checks" data-batch-templates></div></fieldset>
      </div>
      <p data-combinations></p>
      <div class="pe-actions"><button type="button" class="pe-primary" data-text="runBatch" data-run-batch></button>
        <button type="button" data-text="stop" data-stop-batch hidden></button></div>
      <progress data-batch-progress value="0" max="1" hidden></progress>
      <p role="status" class="pe-status" data-batch-status></p>
      <div data-batch-results></div>
    </details>
    <p class="pe-status" role="status" data-trial-status></p>`;
  const doc = panel.ownerDocument;
  const $ = (name) => panel.querySelector(`[data-${name}]`);
  const listen = { signal: app.signal };
  const selection = $("sample");
  const template = $("trial-template");
  const draft = $("draft");
  const fixture = $("fixture");
  const preview = $("preview");
  const batchPanel = $("batch");
  draft.maxLength = MAX_DRAFT_LENGTH;
  let strings = app.strings();
  let workspace;
  let inputRevision = 0;
  let previewSequence = 0;
  let previewSnapshot;
  let previewStatus = "";
  let debounce;
  let trial;
  let comparison;
  let single;
  let trialStatus = "";
  let compareStatus = "";
  let batch;
  let batchStatus = "";
  const selectedExamples = new Set(["daily-reply", "dev-csv"]);
  const selectedTemplates = new Set();

  function templateRef() {
    if (template.value === "editing") return { kind: "editing", ...app.editing() };
    return template.value ? { kind: "saved", id: template.value } : { kind: "default" };
  }

  function params() {
    return { draft: draft.value, template: templateRef(),
      ...(fixture.checked ? { fixtureHistoryId: "sample-history" } : {}) };
  }

  function message(value) {
    if (!value) return "";
    if (typeof value === "string") return strings[value] || strings.provider;
    const label = strings[value.error] || strings.provider;
    return [label, value.status ? `HTTP ${value.status}` : "", value.retryAfter !== undefined ? `${value.retryAfter} s` : "",
      value.durationMs !== undefined ? `${value.durationMs} ms` : ""].filter(Boolean).join(" · ");
  }

  function notify(value) {
    trialStatus = value;
    render();
  }

  function title(item) {
    return localizedName(item, app.locale());
  }

  function renderLibrary() {
    if (!workspace) return;
    const oldSample = selection.value;
    const oldTemplate = template.value;
    selection.replaceChildren(option(doc, "", strings.useSample));
    for (const [kind, label] of [["daily", "dailySamples"], ["development", "developmentSamples"], ["custom", "ownSamples"]]) {
      const group = doc.createElement("optgroup");
      group.label = strings[label];
      for (const item of workspace.samples.filter((sample) => (sample.group ?? "custom") === kind)) {
        group.append(option(doc, item.id, title(item)));
      }
      if (group.children.length) selection.append(group);
    }
    if (workspace.samples.some((sample) => sample.id === oldSample)) selection.value = oldSample;
    const savedDefault = workspace.templates.find((item) => item.id === workspace.defaultTemplateId);
    template.replaceChildren(option(doc, "", `${strings.followDefault} · ${title(savedDefault)}`), option(doc, "editing", strings.editing),
      ...workspace.templates.map((item) => option(doc, item.id, title(item))));
    if (oldTemplate && (oldTemplate === "editing" || workspace.templates.some((item) => item.id === oldTemplate))) template.value = oldTemplate;
    fillChecks($("batch-samples"), workspace.samples, selectedExamples);
    fillChecks($("batch-templates"), workspace.templates, selectedTemplates);
  }

  function fillChecks(container, options, selected) {
    for (const id of selected) {
      if (!options.some((item) => item.id === id)) selected.delete(id);
    }
    container.replaceChildren(...options.map((item) => {
      const label = doc.createElement("label");
      label.className = "pe-toggle";
      const box = doc.createElement("input");
      box.type = "checkbox";
      box.value = item.id;
      box.checked = selected.has(item.id);
      label.append(box, doc.createTextNode(title(item)));
      return label;
    }));
  }

  function block(container, label, text) {
    const group = doc.createElement("div");
    const heading = doc.createElement("strong");
    heading.textContent = label;
    const body = doc.createElement("pre");
    body.textContent = text;
    group.append(heading, body);
    container.append(group);
  }

  function render() {
    const batchActive = Boolean(batch?.active);
    const busy = Boolean(trial || comparison || batchActive);
    const stale = Boolean(single && (single.inputRevision !== inputRevision || single.providerRevision !== app.config()?.revision));
    const count = selectedExamples.size;
    const templateCount = selectedTemplates.size || 1;
    const limited = count > 20 || templateCount > 4 || count * templateCount > 40;
    const runnable = Boolean(workspace && app.config()?.model && !app.signal.aborted);
    $("single").hidden = batchPanel.open;
    $("run-trial").disabled = !runnable || busy || !validDraft(draft.value);
    $("run-batch").disabled = !runnable || busy || !count || limited;
    $("save-sample").disabled = !workspace || !validDraft(draft.value);
    $("delete-sample").hidden = !workspace?.samples.some((item) => item.id === selection.value && !item.group);
    $("trial-status").textContent = message(trialStatus);
    $("compare-status").textContent = message(compareStatus);
    $("trial-result").hidden = !single;
    $("compare").disabled = !single || stale || !single.enhanced || single.original === single.enhanced || busy;
    $("stale").textContent = stale ? strings.compareUnavailable : "";
    $("combinations").textContent = strings.combinations(count, templateCount) + (limited ? ` · ${strings.batchLimit}` : "");
    $("stop-batch").hidden = !batchActive;
    $("stop-batch").disabled = Boolean(batch?.stopRequested);
    $("stop-batch").textContent = strings[batch?.stopRequested ? "stopping" : "stop"];
    const progress = $("batch-progress");
    progress.hidden = !batch?.total;
    progress.max = batch?.total || 1;
    progress.value = batch?.processed || 0;
    $("batch-status").textContent = [batch?.total ? strings.batchProgress(batch.processed, batch.total) : "",
      message(batchStatus)].filter(Boolean).join(" · ");
    $("payload").textContent = previewSnapshot ? JSON.stringify(previewSnapshot.request, null, 2) : message(previewStatus);
  }

  function renderSingle() {
    const diff = $("diff");
    const answers = $("answers");
    diff.replaceChildren();
    answers.replaceChildren();
    if (!single) return;
    block(diff, strings.originalDraft, single.original);
    block(diff, strings.enhancedDraft, single.enhanced);
    if (single.answers) {
      for (const [key, label] of [["original", "originalAnswer"], ["enhanced", "enhancedAnswer"]]) {
        const item = single.answers[key];
        block(answers, strings[label], item.ok ? item.text : message(item));
      }
    }
  }

  async function refreshPreview() {
    clearTimeout(debounce);
    const sequence = ++previewSequence;
    if (!preview.open || batchPanel.open || app.signal.aborted) return;
    previewSnapshot = undefined;
    previewStatus = "pending";
    render();
    try {
      const response = await api.backend.invoke("previewTrial", params());
      if (app.signal.aborted || sequence !== previewSequence || !preview.open || batchPanel.open) return;
      previewSnapshot = response.ok ? response : undefined;
      previewStatus = response.ok ? "" : response;
    } catch {
      if (sequence === previewSequence) previewStatus = "provider";
    }
    if (!app.signal.aborted && sequence === previewSequence) render();
  }

  function changed(inputChanged = true) {
    if (inputChanged) inputRevision += 1;
    previewSequence += 1;
    previewSnapshot = undefined;
    previewStatus = "";
    trialStatus = "";
    compareStatus = "";
    clearTimeout(debounce);
    if (preview.open && !batchPanel.open) {
      previewStatus = "pending";
      debounce = setTimeout(refreshPreview, 200);
    }
    render();
  }

  app.signal.addEventListener("abort", () => clearTimeout(debounce), { once: true });
  for (const control of [template, draft, fixture]) control.addEventListener("input", changed, listen);
  selection.addEventListener("change", () => {
    const sample = workspace.samples.find((item) => item.id === selection.value);
    if (sample) draft.value = sample.draft;
    changed();
  }, listen);
  $("save-sample").addEventListener("click", async () => {
    const result = await app.editWorkspace({ type: "addSample", title: $("sample-title").value, draft: draft.value });
    if (app.signal.aborted) return;
    if (result?.ok) {
      selection.value = result.workspace.samples.at(-1).id;
      $("sample-title").value = "";
      $("manage-sample").open = false;
    }
    notify(result?.ok ? "saved" : result);
  }, listen);
  $("delete-sample").addEventListener("click", async () => {
    const result = await app.editWorkspace({ type: "deleteSample", id: selection.value });
    if (!app.signal.aborted) notify(result?.ok ? "saved" : result);
  }, listen);
  preview.addEventListener("toggle", () => {
    if (preview.open) void refreshPreview();
    else {
      previewSequence += 1;
      previewSnapshot = undefined;
    }
  }, listen);
  $("refresh-preview").addEventListener("click", refreshPreview, listen);

  $("run-trial").addEventListener("click", async () => {
    if ($("run-trial").disabled) return;
    const request = params();
    const revision = inputRevision;
    if (preview.open && !batchPanel.open && previewStatus === "pending") return notify("pending");
    const observed = preview.open && !batchPanel.open ? previewSnapshot : null;
    if (observed) {
      request.expectedProviderRevision = observed.providerRevision;
      request.expectedWorkspaceRevision = observed.workspaceRevision;
    }
    trial = true;
    notify("working");
    try {
      const response = await runJob(api, "startTrial", request, app.signal);
      if (app.signal.aborted || revision !== inputRevision) return;
      if (!response.ok) {
        if (response.error === "conflict") {
          await refreshPreview();
          if (!app.signal.aborted) notify("previewChanged");
          return;
        }
        return notify(response);
      }
      single = { inputRevision: revision, original: request.draft, enhanced: response.text, providerRevision: response.providerRevision };
      if (app.config().revision !== response.providerRevision) await app.refreshConfig();
      if (app.signal.aborted) return;
      $("trial-result").open = false;
      renderSingle();
      notify("finished");
    } catch {
      if (!app.signal.aborted) notify("provider");
    } finally {
      trial = false;
      if (!app.signal.aborted) render();
    }
  }, listen);

  $("compare").addEventListener("click", async () => {
    if ($("compare").disabled) return;
    const source = single;
    const { original, enhanced, providerRevision } = source;
    comparison = true;
    compareStatus = "compareWorking";
    render();
    try {
      const response = await runJob(api, "startCompare", { original, enhanced, providerRevision }, app.signal);
      if (app.signal.aborted || single !== source || source.inputRevision !== inputRevision) return;
      if (response.ok) {
        source.answers = response;
        compareStatus = "";
        renderSingle();
      } else {
        compareStatus = response.error === "conflict" ? "compareUnavailable" : response;
        if (response.error === "conflict") {
          await app.refreshConfig();
          if (app.signal.aborted) return;
          compareStatus = "compareUnavailable";
        }
      }
    } catch {
      if (!app.signal.aborted) compareStatus = "provider";
    } finally {
      comparison = false;
      if (!app.signal.aborted) render();
    }
  }, listen);

  batchPanel.addEventListener("toggle", () => {
    previewSequence += 1;
    previewSnapshot = undefined;
    if (!batchPanel.open && preview.open) void refreshPreview();
    render();
  }, listen);

  for (const [node, set] of [[$("batch-samples"), selectedExamples], [$("batch-templates"), selectedTemplates]]) {
    node.addEventListener("change", (event) => {
      const { value, checked } = event.target;
      if (checked) set.add(value);
      else set.delete(value);
      render();
    }, listen);
  }
  $("all").addEventListener("click", () => {
    for (const item of workspace?.samples ?? []) selectedExamples.add(item.id);
    if (workspace) fillChecks($("batch-samples"), workspace.samples, selectedExamples);
    render();
  }, listen);
  $("none").addEventListener("click", () => {
    selectedExamples.clear();
    if (workspace) fillChecks($("batch-samples"), workspace.samples, selectedExamples);
    render();
  }, listen);

  function renderBatchRows() {
    for (const record of batch?.records.values() ?? []) {
      if (batch.nodes.has(record.index)) continue;
      const row = doc.createElement("details");
      row.className = "pe-fold pe-batch-row";
      const summary = doc.createElement("summary");
      const sample = batch.samples.get(record.sampleId);
      const used = batch.templates.get(record.templateId) ?? strings.editing;
      const state = strings[{ done: "finished", failed: "failed", skipped: "skipped", cancelled: "cancelled" }[record.state]];
      summary.textContent = `${title(sample)} · ${used} · ${state}`;
      const columns = doc.createElement("div");
      columns.className = "pe-columns";
      block(columns, strings.originalDraft, sample.draft);
      block(columns, strings.enhancedDraft, record.state === "done" ? record.text : message(record));
      if (record.state === "done" && record.durationMs !== undefined) {
        const elapsed = doc.createElement("small");
        elapsed.textContent = `${record.durationMs} ms`;
        row.append(summary, columns, elapsed);
      } else row.append(summary, columns);
      batch.nodes.set(record.index, row);
      $("batch-results").append(row);
    }
  }

  async function stopBatch(operation) {
    if (!operation.id) return;
    try {
      const response = await api.backend.invoke("cancelJob", { id: operation.id });
      if (!response.ok) throw new Error("provider");
    } catch {
      if (app.signal.aborted || batch !== operation || !operation.active) return;
      operation.stopRequested = false;
      batchStatus = "provider";
      render();
    }
  }

  $("stop-batch").addEventListener("click", () => {
    if (!batch?.active || batch.stopRequested) return;
    batch.stopRequested = true;
    render();
    void stopBatch(batch);
  }, listen);

  $("run-batch").addEventListener("click", async () => {
    if ($("run-batch").disabled) return;
    const sampleIds = [...selectedExamples];
    const templates = selectedTemplates.size ? [...selectedTemplates].map((id) => ({ kind: "saved", id })) : [templateRef()];
    const operation = { active: true, records: new Map(), nodes: new Map(), total: sampleIds.length * templates.length, processed: 0,
      samples: new Map(workspace.samples.map((sample) => [sample.id, sample])),
      templates: new Map(workspace.templates.map((item) => [item.id, title(item)])) };
    batch = operation;
    $("batch-results").replaceChildren();
    batchStatus = "working";
    render();
    try {
      const response = await runJob(api, "startBatch", { sampleIds, templates }, app.signal, {
        onStart({ id, total }) {
          operation.id = id;
          operation.total = total;
          if (operation.stopRequested) void stopBatch(operation);
        },
        onPoll(progress) {
          operation.processed = progress.processed;
          for (const item of progress.records) operation.records.set(item.index, item);
          renderBatchRows();
          render();
        },
      });
      if (!app.signal.aborted) batchStatus = response.reason ?? response.error ?? "finished";
    } catch {
      if (!app.signal.aborted) batchStatus = "provider";
    } finally {
      operation.active = false;
      if (!app.signal.aborted) render();
    }
  }, listen);

  return {
    update(next) {
      workspace = next;
      renderLibrary();
      changed();
    },
    editingChanged() {
      if (template.value === "editing") changed();
    },
    configChanged() {
      changed(false);
    },
    translate() {
      strings = app.strings();
      translate(panel, strings);
      renderLibrary();
      renderSingle();
      if (batch) {
        batch.nodes.clear();
        $("batch-results").replaceChildren();
        renderBatchRows();
      }
      render();
    },
  };
}
