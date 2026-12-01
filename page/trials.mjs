import { runJob } from "../shared/enhance.mjs";
import { localizedName, translate } from "../shared/locale.mjs";
import { MAX_DRAFT_LENGTH } from "../shared/settings.mjs";
import { acceptsHistory, validDraft } from "../shared/templates.mjs";
import { mountTabs } from "./tabs.mjs";

function option(document, value, text) {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = text;
  return node;
}

export function mountTrials(panel, api, app) {
  panel.innerHTML = `
    <div class="pe-segmented" data-trial-modes role="tablist" aria-label="试跑方式">
      <button type="button" id="pe-single-tab" role="tab" aria-selected="true" aria-controls="pe-single-trial" data-view="single">单条试跑</button>
      <button type="button" id="pe-batch-tab" role="tab" aria-selected="false" aria-controls="pe-batch-trial" data-view="batch" tabindex="-1">批量试跑</button>
    </div>
    <div id="pe-single-trial" class="pe-trial-grid" data-single role="tabpanel" aria-labelledby="pe-single-tab">
      <section class="pe-card pe-trial-input">
        <div>
          <span class="pe-field-title" id="pe-current-instruction">本次指令</span>
          <div class="pe-instruction-control">
            <select aria-labelledby="pe-current-instruction" data-trial-template></select>
            <button type="button" data-edit-instruction aria-haspopup="dialog">编辑指令</button>
          </div>
        </div>
        <div class="pe-section-heading">
          <label for="pe-trial-draft" class="pe-field-title" data-text="draft"></label>
          <select aria-label="选择样例" data-sample></select>
        </div>
        <textarea id="pe-trial-draft" data-draft rows="9" placeholder="贴入或输入想改写的草稿"></textarea>
        <div class="pe-actions pe-trial-actions">
          <button type="button" class="pe-primary" data-text="runTrial" data-run-trial></button>
          <button type="button" aria-expanded="false" aria-controls="pe-preview-request" data-open-preview data-text="previewRequest"></button>
          <button type="button" aria-expanded="false" aria-controls="pe-trial-options" data-open-options>更多选项 ⌄</button>
        </div>
        <div id="pe-trial-options" class="pe-trial-options" data-trial-options hidden>
          <label class="pe-toggle"><input type="checkbox" data-fixture><span data-text="fixtureHistory"></span></label>
          <details class="pe-fold" data-manage-sample>
            <summary data-text="saveSample"></summary>
            <label><span data-text="sampleTitle"></span><input data-sample-title maxlength="80"></label>
            <div class="pe-actions"><button type="button" data-text="saveSample" data-save-sample></button></div>
          </details>
          <button type="button" data-text="deleteSample" data-delete-sample hidden></button>
        </div>
        <details id="pe-preview-request" class="pe-fold" data-preview>
          <summary hidden data-text="previewRequest"></summary>
          <button type="button" data-text="refreshPreview" data-refresh-preview></button>
          <button type="button" data-count-request>估算请求 Token</button><small data-token-estimate></small>
          <pre data-payload></pre>
        </details>
        <p class="pe-status" role="status" data-trial-status></p>
      </section>
      <section class="pe-card pe-trial-output">
        <div class="pe-section-heading">
          <h3 data-text="enhancedDraft"></h3>
          <button type="button" data-copy-trial hidden data-text="copy"></button>
        </div>
        <p class="pe-output-empty" data-result-empty>运行试改写后，结果会显示在这里。</p>
        <div class="pe-result-content" data-trial-result hidden>
          <small data-result-meta></small>
          <div data-diff></div>
          <details class="pe-fold" data-original-request>
            <summary data-text="originalDraft"></summary>
            <pre></pre>
          </details>
          <details class="pe-fold" data-sent-request hidden>
            <summary>本次实际发送的请求</summary>
            <pre></pre>
          </details>
          <div class="pe-actions"><button type="button" data-compare data-text="compareAnswers"></button></div>
          <small data-stale></small>
          <p class="pe-status" role="status" data-compare-status></p>
          <div class="pe-columns" data-answers></div>
        </div>
      </section>
    </div>
    <details id="pe-batch-trial" class="pe-card pe-batch" data-batch role="tabpanel" aria-labelledby="pe-batch-tab" hidden>
      <summary hidden data-text="batch"></summary>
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
    </details>`;
  const doc = panel.ownerDocument;
  const $ = (name) => panel.querySelector(`[data-${name}]`);
  const listen = { signal: app.signal };
  const selection = $("sample");
  const template = $("trial-template");
  const draft = $("draft");
  const fixture = $("fixture");
  const preview = $("preview");
  $("count-request").addEventListener("click", async () => {
    const observed = previewSnapshot;
    if (!observed) return;
    const reply = await api.backend.invoke("countWorkbenchTokens", { texts: [JSON.stringify(observed.request)] }).catch(() => null);
    if (!app.signal.aborted && observed === previewSnapshot) {
      $("token-estimate").textContent = reply?.ok ? `请求 JSON 约 ${reply.counts[0]} Token · o200k_base` : "计数暂不可用";
    }
  }, listen);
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

  mountTabs($("trial-modes"), app.signal, (view) => {
    batchPanel.hidden = view !== "batch";
    batchPanel.open = view === "batch";
    render();
  });

  function templateRef() {
    if (template.value === "editing") return { kind: "editing", ...app.editing() };
    return template.value ? { kind: "saved", id: template.value } : { kind: "default" };
  }

  function params() {
    return { draft: draft.value, template: templateRef(),
      ...(fixture.checked && !fixture.disabled ? { fixtureHistoryId: "sample-history" } : {}) };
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
    const saved = doc.createElement("optgroup");
    saved.label = "已保存模板";
    saved.append(...workspace.templates.map((item) => option(doc, item.id, title(item))));
    template.replaceChildren(option(doc, "", `${strings.followDefault} · ${title(savedDefault)}`),
      saved, option(doc, "editing", strings.editing));
    if (oldTemplate && (oldTemplate === "editing" || workspace.templates.some((item) => item.id === oldTemplate))) {
      template.value = oldTemplate;
    }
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
    $("edit-instruction").disabled = !workspace;
    template.title = template.selectedOptions[0]?.textContent ?? "";
    const selected = workspace?.templates.find(({ id }) => id === (template.value || workspace.defaultTemplateId));
    const historyTemplate = template.value === "editing" ? app.editing() : selected;
    fixture.disabled = !historyTemplate || !acceptsHistory(historyTemplate);
    $("open-options").textContent = fixture.checked && !fixture.disabled ? "更多选项 · 含示例历史" : "更多选项 ⌄";
    $("run-trial").disabled = !runnable || busy || !validDraft(draft.value);
    $("run-batch").disabled = !runnable || busy || !count || limited;
    $("save-sample").disabled = !workspace || !validDraft(draft.value);
    $("delete-sample").hidden = !workspace?.samples.some((item) => item.id === selection.value && !item.group);
    $("trial-status").textContent = message(trialStatus);
    $("compare-status").textContent = message(compareStatus);
    $("trial-result").hidden = !single;
    $("result-empty").hidden = Boolean(single);
    $("copy-trial").hidden = !single;
    $("result-meta").textContent = single ? `${stale ? "上次结果 · " : ""}${single.instruction} · ${single.model}` : "";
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
    const sent = $("sent-request");
    diff.replaceChildren();
    answers.replaceChildren();
    sent.hidden = !single?.audit;
    if (!single) return;
    const output = doc.createElement("pre");
    output.className = "pe-output-text";
    output.textContent = single.enhanced;
    diff.append(output);
    $("original-request").querySelector("pre").textContent = single.original;
    if (single.audit) {
      sent.querySelector("pre").textContent = JSON.stringify(single.audit.request, null, 2);
    }
    if (single.answers) {
      for (const [key, label] of [["original", "originalAnswer"], ["enhanced", "enhancedAnswer"]]) {
        const item = single.answers[key];
        block(answers, strings[label], item.ok ? item.text : message(item));
      }
    }
  }

  async function refreshPreview() {
    $("token-estimate").textContent = "";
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
  $("edit-instruction").addEventListener("click", () => app.openInstruction(templateRef()), listen);
  $("open-preview").addEventListener("click", () => { preview.open = !preview.open; }, listen);
  $("open-options").addEventListener("click", () => {
    const options = $("trial-options");
    options.hidden = !options.hidden;
    $("open-options").setAttribute("aria-expanded", String(!options.hidden));
  }, listen);
  $("copy-trial").addEventListener("click", async () => {
    if (!single) return;
    try {
      await doc.defaultView.navigator.clipboard.writeText(single.enhanced);
      if (!app.signal.aborted) notify("copied");
    } catch {
      if (!app.signal.aborted) notify("clipboardUnavailable");
    }
  }, listen);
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
    $("open-preview").setAttribute("aria-expanded", String(preview.open));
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
    const instruction = template.selectedOptions[0]?.textContent;
    const model = app.config()?.model;
    if (preview.open && !batchPanel.open && previewStatus === "pending") return notify("pending");
    const observed = preview.open && !batchPanel.open ? previewSnapshot : null;
    if (observed) {
      request.expectedProviderRevision = observed.providerRevision;
      request.expectedWorkspaceRevision = observed.workspaceRevision;
      if (observed.audit) request.previewDigest = observed.audit.digest;
    }
    trial = true;
    notify("working");
    try {
      const response = await runJob(api, "startTrial", request, app.signal);
      if (app.signal.aborted || revision !== inputRevision) return;
      if (!response.ok) {
        if (["conflict", "previewChanged"].includes(response.error)) {
          await refreshPreview();
          if (!app.signal.aborted) notify("previewChanged");
          return;
        }
        return notify(response);
      }
      single = { inputRevision: revision, original: request.draft, enhanced: response.text, providerRevision: response.providerRevision,
        audit: response.audit, instruction, model };
      if (app.config().revision !== response.providerRevision) await app.refreshConfig();
      if (app.signal.aborted) return;
      $("sent-request").open = false;
      $("original-request").open = false;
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
    previewInputs: () => ({ draft: draft.value, includeHistory: fixture.checked }),
    setFixtureHistory(checked) {
      if (fixture.checked === checked) return;
      fixture.checked = checked;
      changed();
    },
    useEditing() {
      template.value = "editing";
      changed();
    },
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
