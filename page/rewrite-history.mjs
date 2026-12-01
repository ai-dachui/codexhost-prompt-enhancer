
export function mountRewriteHistory(panel, api, signal) {
  const doc = panel.ownerDocument;
  const listen = { signal };
  const content = el("div");
  const status = el("p", "", "pe-status");
  status.setAttribute("role", "status");
  const settings = el("label", undefined, "pe-toggle");
  const save = el("input");
  save.type = "checkbox";
  settings.append(save, "在本机保留改写记录");
  const clear = el("button", "清空记录");
  clear.type = "button";
  clear.hidden = true;
  const confirmation = el("div", "清空本机的改写记录？", "pe-actions");
  confirmation.hidden = true;
  const confirm = el("button", "确认清空");
  const cancel = el("button", "取消");
  confirmation.append(confirm, cancel);
  const controls = el("div", undefined, "pe-actions");
  controls.append(settings, clear, confirmation);
  const retry = el("button", "重新加载");
  retry.type = "button";
  retry.hidden = true;
  panel.append(controls, content, status, retry);
  let loading = false;

  function el(tag, text, className) {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  const number = new Intl.NumberFormat("zh-CN");
  const money = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 6 });
  const time = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const sourceLabels = { enhance: "聊天", trial: "单条试跑", batch: "批量试跑" };
  const durationLabel = (ms) => ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} 毫秒`;
  function costLabel(cost) {
    if (!cost) return "未返回";
    const value = money.format(cost.amount);
    return cost.currency ? `${cost.currency} ${value}` : `${value}（单位未注明）`;
  }

  function rewriteDetails(body, row) {
    const facts = el("dl", undefined, "pe-run-facts");
    const usage = row.usage;
    const tokenCount = (value) => value == null ? "—" : number.format(value);
    const tokens = usage?.total == null && usage?.input == null && usage?.output == null ? "未返回" :
      `输入 ${tokenCount(usage.input)} · 输出 ${tokenCount(usage.output)} · 合计 ${tokenCount(usage.total)}`;
    const cost = usage?.cost;
    const costText = cost ? `${costLabel(cost)} · ${cost.source === "estimate" ? "按费率估算" : "服务商返回"}` : "未返回";
    for (const [label, value] of [["模板", row.templateName], ["模型", row.model],
      ["模型耗时", durationLabel(row.durationMs)], ["Token", tokens], ["费用", costText]]) {
      const group = el("div");
      group.append(el("dt", label), el("dd", value));
      facts.append(group);
    }
    if (cost?.upstream != null) {
      const group = el("div");
      group.append(el("dt", "BYOK 上游费用"), el("dd", costLabel({ amount: cost.upstream, currency: cost.currency })));
      facts.append(group);
    }
    const comparison = el("div", undefined, "pe-columns pe-run-comparison");
    for (const [label, value] of [["改写前", row.before], ["改写后", row.after]]) {
      const column = el("div");
      const text = el("pre", value);
      text.tabIndex = 0;
      text.setAttribute("aria-label", label);
      column.append(el("strong", label), text);
      comparison.append(column);
    }
    body.replaceChildren(facts, comparison);

  }

  function rewriteRow(row) {
    const item = el("details", undefined, "pe-rewrite-row");
    item.dataset.rewriteId = row.id;
    const summary = el("summary");
    const caption = el("span", undefined, "pe-run-caption");
    caption.append(el("strong", row.excerpt), el("small",
      [row.templateName, sourceLabels[row.source], time.format(row.at), row.source === "enhance" && (row.applied ? "已写回" : "已生成")].filter(Boolean).join(" · ")));
    const metrics = el("span", undefined, "pe-run-metrics");
    metrics.append(el("span", durationLabel(row.durationMs)));
    if (row.usage?.total != null) metrics.append(el("span", `${number.format(row.usage.total)} Token`));
    if (row.usage?.cost) metrics.append(el("span", `${row.usage.cost.source === "estimate" ? "约 " : ""}${costLabel(row.usage.cost)}`));
    if (row.cardCount) metrics.append(el("span", `${row.cardCount} 张卡`));
    summary.append(caption, metrics);
    const body = el("div", undefined, "pe-run-body");
    item.append(summary, body);
    let loading = false;
    let loaded = false;
    item.addEventListener("toggle", async () => {
      if (!item.open || loaded || loading || signal.aborted) return;
      loading = true;
      body.textContent = "正在读取…";
      try {
        const response = await api.backend.invoke("rewriteRecord", { id: row.id });
        if (!response.ok) throw Error("rewrite record");
        if (!signal.aborted && item.isConnected) {
          rewriteDetails(body, response.record);
          loaded = true;
        }
      } catch {
        if (!signal.aborted) body.textContent = "无法读取这条记录。重新展开可重试。";
      } finally {
        loading = false;
      }
    });
    return item;
  }

  function renderHistory(rows) {
    const history = el("section", undefined, "pe-card pe-rewrite-history");
    const title = el("div", undefined, "pe-section-heading");
    title.append(el("h4", "最近改写"), el("small", `${rows.length} / 100 条 · 本机保留`));
    history.append(title);
    if (!rows.length) history.append(el("p", "完成一次改写后，记录会显示在这里。", "pe-status"));
    if (rows.length) {
      const list = el("div", undefined, "pe-rewrite-list");
      const more = el("button", "显示更多");
      more.type = "button";
      let shown = 0;
      const showNext = () => {
        list.append(...rows.slice(shown, shown + 15).map(rewriteRow));
        shown += 15;
        more.hidden = shown >= rows.length;
      };
      more.addEventListener("click", showNext);
      showNext();
      history.append(list, more);
    }
    content.replaceChildren(history);
  }

  async function refresh() {
    if (loading || signal.aborted) return;
    loading = true;
    retry.hidden = true;
    status.textContent = "正在读取改写记录…";
    try {
      const reply = await api.backend.invoke("listRewriteRecords");
      if (!reply.ok) throw Error("rewrites");
      if (!signal.aborted) {
        save.checked = reply.enabled;
        clear.hidden = !reply.rewrites.length;
        renderHistory(reply.rewrites);
        status.textContent = "";
      }
    } catch {
      if (!signal.aborted) {
        status.textContent = "改写记录读取失败。";
        retry.hidden = false;
      }
    } finally {
      loading = false;
    }
  }

  save.addEventListener("change", async () => {
    const enabled = save.checked;
    save.disabled = true;
    try {
      const previous = await api.storage.get();
      await api.storage.set({ ...previous, saveRewriteHistory: enabled });
    } catch {
      save.checked = !enabled;
      status.textContent = "设置保存失败，请重试。";
    } finally {
      save.disabled = false;
    }
  }, listen);
  clear.addEventListener("click", () => { confirmation.hidden = false; confirm.focus(); }, listen);
  cancel.addEventListener("click", () => { confirmation.hidden = true; clear.focus(); }, listen);
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      const reply = await api.backend.invoke("clearRewriteRecords");
      if (!reply.ok) throw Error("clear");
      confirmation.hidden = true;
      await refresh();
      save.focus();
    } catch {
      status.textContent = "清空失败，请重试。";
    } finally {
      confirm.disabled = false;
    }
  }, listen);
  retry.addEventListener("click", () => void refresh(), listen);
  return { open: refresh };
}
