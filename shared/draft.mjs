import { normalizeText } from "./settings.mjs";

export const EDITOR_SELECTOR = {
  web: '[data-cx-region="conversation"] [data-composer-input][role="textbox"][contenteditable="true"]',
  desktop: '[data-codex-composer][role="textbox"][contenteditable="true"]',
};

export function eligible(element, hostTarget) {
  const requestSelector = "[data-codex-composer-request], [data-codex-composer-request-navigation]";
  return element?.matches?.(EDITOR_SELECTOR[hostTarget] ?? EDITOR_SELECTOR.desktop) &&
    element.getClientRects().length > 0 &&
    !element.closest('[hidden], [aria-hidden="true"], [inert]') &&
    !element.closest(requestSelector) &&
    !(hostTarget === "desktop" && element.closest("[data-codex-composer-root]")?.querySelector(requestSelector)) &&
    element.getAttribute("aria-disabled") !== "true";
}

export function activeDraft(doc, hostTarget, lastFocused) {
  const candidates = Array.from(doc.querySelectorAll(EDITOR_SELECTOR[hostTarget] ?? EDITOR_SELECTOR.desktop))
    .filter((element) => eligible(element, hostTarget));
  return candidates.find((element) => element === doc.activeElement) ||
    (candidates.length === 1 ? candidates[0] : candidates.find((element) => element === lastFocused));
}

export function readDraft(element, hostTarget) {
  if (hostTarget === "desktop" && element.children.length &&
      Array.from(element.children).every((child) => child.tagName === "P")) {
    return normalizeText(Array.from(element.children, (child) =>
      child.textContent ? child.innerText : "").join("\n"));
  }
  return normalizeText(element.innerText);
}

export function captureDraft(element, hostTarget, signal) {
  const doc = element.ownerDocument;
  const rootSelector = hostTarget === "web" ? '[data-cx-region="conversation"]' : "[data-codex-composer-root]";
  const root = element.closest(rootSelector);
  const viewUrl = doc.location.href;
  const text = readDraft(element, hostTarget);
  const content = element.textContent;
  const blocks = element.childElementCount;
  const hasChanged = () => element.textContent !== content || element.childElementCount !== blocks;
  let dirty = false;
  const markDirty = () => { dirty = true; };
  const events = ["beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "paste", "cut", "drop"];
  for (const type of events) element.addEventListener(type, markDirty, { capture: true });
  const observer = new doc.defaultView.MutationObserver(() => { if (hasChanged()) markDirty(); });
  observer.observe(element, { subtree: true, childList: true, characterData: true });

  function dispose() {
    observer.disconnect();
    for (const type of events) element.removeEventListener(type, markDirty, true);
    signal.removeEventListener("abort", dispose);
  }
  signal.addEventListener("abort", dispose, { once: true });
  return {
    text,
    unchanged: () => !signal.aborted && !dirty && !hasChanged() &&
      eligible(element, hostTarget) && element.closest(rootSelector) === root &&
      doc.location.href === viewUrl,
    dispose,
  };
}

function watchUserEdits(element) {
  let writing = false;
  let edited = false;
  const events = ["beforeinput", "input", "compositionstart", "compositionupdate", "paste", "cut", "drop"];
  const mark = () => { if (!writing) edited = true; };
  for (const event of events) element.addEventListener(event, mark, true);
  return {
    unchanged: () => !edited,
    dispatch(operation) {
      writing = true;
      try { return operation(); } finally { writing = false; }
    },
    dispose() {
      for (const event of events) element.removeEventListener(event, mark, true);
    },
  };
}

export async function writeDraft(element, text, canApply, hostTarget, segment, currentWatch) {
  const editWatch = currentWatch ?? watchUserEdits(element);
  try {
    return await applyDraft(element, text, () => canApply() && editWatch.unchanged(), hostTarget, segment, editWatch);
  } finally {
    if (!currentWatch) editWatch.dispose();
  }
}

async function applyDraft(element, text, canApply, hostTarget, segment, editWatch) {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const selection = doc.getSelection();
  if (!view || !selection || !canApply()) return false;
  element.focus({ preventScroll: true });
  // Lexical can restore its previous caret asynchronously after a focus change.
  if (hostTarget === "web") await new Promise((resolve) => setTimeout(resolve, 30));
  if (!canApply()) return false;
  const range = doc.createRange();
  if (segment) {
    range.setStart(segment.node, segment.start);
    range.setEnd(segment.node, segment.end);
  } else range.selectNodeContents(element);
  const select = () => {
    selection.removeAllRanges();
    selection.addRange(range.cloneRange());
  };
  const hasSelection = () => {
    if (selection.rangeCount !== 1 || selection.isCollapsed ||
        !element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) return false;
    if (!segment) return true;
    const selected = selection.getRangeAt(0);
    return selected.startContainer === segment.node && selected.endContainer === segment.node &&
      selected.startOffset === segment.start && selected.endOffset === segment.end;
  };
  select();
  await new Promise((resolve) => setTimeout(resolve, 45));
  if (!canApply()) return false;
  if (hostTarget === "web" && !hasSelection()) select();
  if (!hasSelection() || (hostTarget === "desktop" && doc.activeElement !== element)) return false;

  // Desktop's paste handler normalizes paragraph spacing. Use its native text
  // input route, which CodexHost also uses to insert harness command arguments.
  if (hostTarget === "desktop") {
    if (!editWatch.dispatch(() => doc.execCommand?.("insertText", false, text))) return false;
    await new Promise((resolve) => setTimeout(resolve, 90));
    return editWatch.unchanged();
  }

  if (!view.DataTransfer || !view.ClipboardEvent) return false;
  const data = new view.DataTransfer();
  data.setData("text/plain", text);
  const event = new view.ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData: data });
  editWatch.dispatch(() => element.dispatchEvent(event));
  if (!event.defaultPrevented) return false;
  await new Promise((resolve) => setTimeout(resolve, 90));
  return editWatch.unchanged();
}

export async function rewriteSegments(editor, changes, hostTarget, signal, canContinue) {
  const watch = watchUserEdits(editor);
  try {
    return await editSegments(editor, changes, hostTarget, signal, () => canContinue() && watch.unchanged(), watch);
  } finally {
    watch.dispose();
  }
}

async function editSegments(editor, changes, hostTarget, signal, canContinue, watch) {
  const inverse = [];
  const sameSpacing = (actual, expected) => typeof actual === "string" &&
    actual.replace(/\u00a0/g, " ") === expected.replace(/\u00a0/g, " ");
  for (const change of [...changes].reverse()) {
    const { node, raw, start, end, replacement } = change;
    if (!canContinue() || !editor.contains(node) || node.data !== raw) return { complete: false, inverse };
    const path = [];
    for (let child = node; child !== editor; child = child.parentNode) {
      path.unshift(Array.prototype.indexOf.call(child.parentNode.childNodes, child));
    }
    const expected = raw.slice(0, start) + replacement + raw.slice(end);
    const snapshot = captureDraft(editor, hostTarget, signal);
    let applied;
    try {
      applied = await writeDraft(editor, replacement, () => snapshot.unchanged() && canContinue(), hostTarget, change, watch);
    } finally {
      snapshot.dispose();
    }
    const updated = editor.contains(node) && sameSpacing(node.data, expected)
      ? node
      : path.reduce((parent, index) => parent?.childNodes[index], editor);
    if (!applied || !canContinue() || !sameSpacing(updated?.data, expected)) return { complete: false, inverse };
    inverse.push({ node: updated, raw: updated.data, start, end: start + replacement.length, replacement: raw.slice(start, end) });
  }
  return { complete: true, inverse };
}
