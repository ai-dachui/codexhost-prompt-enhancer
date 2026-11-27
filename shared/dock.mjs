const STORAGE = "codexhost-prompt-enhancer.widget-position.v1";
const INSET = 16;
const SNAP = 44;

export function installDock(widget, button, signal, hostTarget, getEditor) {
  const view = widget.ownerDocument.defaultView;
  const toolbar = button.closest(".pe-toolbar") ?? button;
  const composerSelector = "[data-codex-composer-root]";
  const anchorSelector = '[data-composer-leading-controls] [data-composer-navigation-target="add-context"]';
  const controlSelector = 'button, [role="button"], input, select, [role="combobox"], [data-composer-navigation-target]';
  let composer;
  let editor;
  let frame = 0;
  const mutation = new view.MutationObserver(schedule);
  const resize = new view.ResizeObserver(schedule);
  let position;
  let drag;
  let suppressClick = false;
  let touchExpanded = false;
  try {
    const saved = JSON.parse(view.localStorage.getItem(STORAGE) || "null");
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) &&
        [null, "left", "right"].includes(saved.edge)) position = saved;
  } catch { /* The widget still works when storage is unavailable. */ }

  function align() {
    if (!composer || composer.closest("[data-codex-composer-request], [data-codex-composer-request-navigation]") ||
        composer.querySelector("[data-codex-composer-request], [data-codex-composer-request-navigation]")) return false;
    const anchors = [...composer.querySelectorAll(anchorSelector)].filter((item) => item.closest(composerSelector) === composer &&
      item.getClientRects().length && view.getComputedStyle(item).visibility === "visible");
    if (anchors.length !== 1) return false;
    const anchor = anchors[0].getBoundingClientRect();
    const bounds = composer.getBoundingClientRect();
    const draft = editor.getBoundingClientRect();
    const y = anchor.top + anchor.height / 2;
    const height = toolbar.offsetHeight;
    const width = toolbar.offsetWidth;
    if (!height || !width || (y - height / 2) < draft.bottom - 1 ||
        y + height / 2 > Math.min(bounds.bottom, view.innerHeight) || y - height / 2 < bounds.top) return false;
    let left = anchor.right + 6;
    const end = Math.min(bounds.right, view.innerWidth) - 8;
    const occupied = Array.from(composer.querySelectorAll(controlSelector))
      .filter((item) => item.closest(composerSelector) === composer &&
        !item.closest('[hidden], [aria-hidden="true"], [inert]') && view.getComputedStyle(item).visibility === "visible")
      .map((item) => item.getBoundingClientRect())
      .filter((rect) => rect.width && rect.height && rect.bottom > y - height / 2 && rect.top < y + height / 2)
      .sort((a, b) => a.left - b.left);
    for (const rect of occupied) {
      if (rect.left >= left + width + 6) break;
      left = Math.max(left, rect.right + 6);
    }
    if (left < 8 || left + width > end) return false;
    widget.dataset.aligned = "";
    widget.style.setProperty("--pe-dock-x", `${left + width / 2}px`);
    widget.style.setProperty("--pe-dock-y", `${y}px`);
    widget.dataset.panelSide = left < view.innerWidth / 2 ? "right" : "left";
    widget.toggleAttribute("data-panel-below", y < view.innerHeight * 0.4);
    return true;
  }

  function fitPanel() {
    const bounds = toolbar.getBoundingClientRect();
    const width = view.innerWidth;
    const font = parseFloat(view.getComputedStyle(widget.ownerDocument.documentElement).fontSize);
    const panelWidth = Math.min(22 * font, width - 16);
    const origin = widget.dataset.panelSide === "right" ? bounds.left : bounds.right - panelWidth;
    const left = Math.max(8, Math.min(origin, width - panelWidth - 8));
    widget.style.setProperty("--pe-panel-left", `${left - bounds.left}px`);
  }

  function render() {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    const nextEditor = hostTarget === "desktop" ? getEditor?.() : undefined;
    const nextComposer = nextEditor?.closest(composerSelector);
    if (nextEditor !== editor || nextComposer !== composer) {
      mutation.disconnect();
      resize.disconnect();
      resize.observe(toolbar);
      editor = nextEditor;
      composer = nextComposer;
      if (composer) {
        mutation.observe(composer, { subtree: true, childList: true, attributes: true,
          attributeFilter: ["class", "style", "hidden", "aria-hidden", "disabled", "inert"] });
        resize.observe(composer);
        resize.observe(editor);
      }
    }
    delete widget.dataset.aligned;
    if (!position) {
      delete widget.dataset.positioned;
      delete widget.dataset.edge;
      if (align()) fitPanel();
      return;
    }
    const width = view.innerWidth;
    const height = view.innerHeight;
    const clamp = (value, max, margin) => Math.max(margin, Math.min(max - margin, value * max));
    const { edge, x, y } = position;
    widget.dataset.positioned = "";
    if (edge) widget.dataset.edge = edge;
    else delete widget.dataset.edge;
    widget.toggleAttribute("data-expanded", touchExpanded);
    const halfButton = Math.min(width / 2, Math.max(INSET, toolbar.offsetWidth / 2 + 4));
    widget.style.setProperty("--pe-dock-x", `${clamp(x, width, halfButton)}px`);
    widget.style.setProperty("--pe-dock-y", `${clamp(y, height, INSET)}px`);
    widget.dataset.panelSide = (edge === "left" || (!edge && x < 0.55)) ? "right" : "left";
    widget.toggleAttribute("data-panel-below", y < 0.4);
    fitPanel();
  }

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const rect = toolbar.getBoundingClientRect();
    suppressClick = false;
    delete widget.dataset.justDocked;
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, moved: false, previous: position };
    button.setPointerCapture(event.pointerId);
  }, { signal });

  button.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    widget.dataset.dragging = "";
    touchExpanded = false;
    position = { x: (drag.x + dx) / view.innerWidth, y: (drag.y + dy) / view.innerHeight, edge: null };
    render();
  }, { signal });

  button.addEventListener("pointerup", (event) => {
    if (event.pointerId !== drag?.id) return;
    if (drag.moved) {
      const edge = event.clientX <= SNAP ? "left" : event.clientX >= view.innerWidth - SNAP ? "right" : null;
      position = { ...position, edge };
      widget.toggleAttribute("data-just-docked", Boolean(edge));
      suppressClick = true;
      try { view.localStorage.setItem(STORAGE, JSON.stringify(position)); } catch { /* Optional persistence. */ }
    }
    drag = undefined;
    delete widget.dataset.dragging;
    render();
  }, { signal });

  button.addEventListener("pointercancel", () => {
    if (!drag) return;
    position = drag.previous;
    drag = undefined;
    delete widget.dataset.dragging;
    if (position) render();
    else delete widget.dataset.positioned;
  }, { signal });

  button.addEventListener("click", (event) => {
    if (suppressClick) {
      suppressClick = false;
      event.stopImmediatePropagation();
      return;
    }
    if (position?.edge && event.pointerType === "touch" && !touchExpanded) {
      touchExpanded = true;
      render();
      event.stopImmediatePropagation();
    }
  }, { capture: true, signal });
  button.addEventListener("pointerleave", () => { delete widget.dataset.justDocked; }, { signal });
  widget.ownerDocument.addEventListener("pointerdown", (event) => {
    if (touchExpanded && !event.composedPath().includes(widget)) {
      touchExpanded = false;
      render();
    }
  }, { capture: true, signal });
  function schedule() {
    if (!frame) frame = view.requestAnimationFrame(render);
  }
  resize.observe(toolbar);
  view.addEventListener("resize", schedule, { signal });
  view.addEventListener("scroll", schedule, { capture: true, passive: true, signal });
  view.visualViewport?.addEventListener("resize", schedule, { signal });
  view.visualViewport?.addEventListener("scroll", schedule, { signal });
  signal.addEventListener("abort", () => {
    mutation.disconnect();
    resize.disconnect();
    if (frame) view.cancelAnimationFrame(frame);
  }, { once: true });
  render();
  return { schedule };
}
