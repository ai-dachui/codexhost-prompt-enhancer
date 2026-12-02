// The Windows Chat view renders a transcript and a separate composer form.
// The portal in that form encodes Chat identities as "chatgpt:<id>".
export const CHAT_FORM = "form[data-chatgpt-composer]";
export const CHAT_TRANSCRIPT = "[data-chatgpt-conversation-selection-target]";
export const CHAT_TURN = "[data-chatgpt-conversation-turn-id]";
const CODEX_ROOT = "[data-codex-composer-root]";
const PORTAL = "[data-above-composer-portal][data-above-composer-conversation-id]";
const EXCLUDED = '[hidden],[inert],[aria-hidden="true"],[data-rail-chat-transcript],[data-right-panel-composer-overlay-content],[role="dialog"]';
const EDITABLE = '[contenteditable="true"]:is(.ProseMirror,[role="textbox"],[data-codex-composer])';
const visible = node => !node.closest(EXCLUDED) && node.getClientRects().length > 0;

function binding(root) {
  if (!root) return "";
  const ids = new Set([...root.querySelectorAll(PORTAL)]
    .filter(portal => portal.closest(CHAT_FORM+","+CODEX_ROOT) === root)
    .map(portal => portal.getAttribute("data-above-composer-conversation-id")).filter(Boolean));
  return ids.size === 1 ? ids.values().next().value : "";
}

export function chatComposerRoot(node) {
  const form = node?.closest?.(CHAT_FORM);
  if (form) return form;
  const root = node?.closest?.(CODEX_ROOT);
  return root && binding(root).startsWith("chatgpt:") ? root : null;
}

// The direct turn-list renderer has no selection-target attribute. Use only the
// visible Chat turn group, and reject a second pane or conflicting message owners.
function turnContainer(doc, form, id) {
  const turns = [...doc.querySelectorAll(CHAT_TURN)].filter(visible);
  if (!turns.length) return null;
  const paneSelector = '[data-thread-find-target="conversation"],[data-app-action-timeline-scroll],main,[role="main"]';
  const pane = turns[0].closest(paneSelector);
  if (turns.some(turn => turn.closest(paneSelector) !== pane)) return null;
  const main = form?.closest('main,[role="main"]');
  if (main && turns.some(turn => turn.closest('main,[role="main"]') && !main.contains(turn))) return null;
  let group = pane || turns[0].parentElement;
  while (group && !turns.every(turn => group.contains(turn))) group = group.parentElement;
  if (!group || group === doc.body || group === doc.documentElement) return null;
  const markers = group.querySelectorAll("[data-chatgpt-selection-conversation-id],[data-response-annotation-conversation]");
  const owners = new Set();
  for (const marker of markers) {
    if (!marker.closest(CHAT_TURN) || marker.closest(EXCLUDED)) continue;
    const owner = marker.getAttribute("data-chatgpt-selection-conversation-id") ||
      marker.getAttribute("data-response-annotation-conversation");
    if (owner) owners.add(owner.replace(/^chatgpt:/,""));
  }
  if (owners.size > 1 || (id && owners.size && !owners.has(id))) return null;
  return group;
}

// Only the map uses this path. A visible turn list alone cannot authorize
// editing a composer, saving chat metadata or attaching history to a request.
export function unboundChatTurns(doc) {
  if (!doc.querySelector(CHAT_TURN)) return null;
  const roots = [...doc.querySelectorAll(CHAT_FORM+","+CODEX_ROOT)].filter(visible);
  if (roots.length > 1 || roots.some(root=>binding(root))) return null;
  return turnContainer(doc, roots[0], null);
}

export function desktopChat(doc) {
  if (!doc?.querySelectorAll) return null;
  const candidates = [...doc.querySelectorAll(CHAT_FORM)].filter(visible);
  const legacy = [...doc.querySelectorAll(CODEX_ROOT)].filter(visible);
  const route = /^\/c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i.exec(doc.location?.pathname || "")?.[1];
  for (const root of legacy) {
    if (candidates.some(form => form.contains(root) || root.contains(form))) continue;
    const id = binding(root);
    if (!id.startsWith("chatgpt:") && !(route && (!id || id === route) && doc.querySelector(CHAT_TURN))) return null;
    candidates.push(root);
  }
  const transcripts = [...doc.querySelectorAll(CHAT_TRANSCRIPT)].filter(visible);
  if (candidates.length > 1 || transcripts.length > 1) return null;
  const form = candidates[0];
  let container = transcripts[0];
  const typedId = binding(form) || binding(form?.closest(CODEX_ROOT));
  const formId = typedId.startsWith("chatgpt:") ? typedId.slice(8) : null;
  if (route && formId && route !== formId) return null;
  const id = formId || route;
  if (!container && id && id !== "new") {
    const targets = [...doc.querySelectorAll('[data-thread-find-target="conversation"]')].filter(visible).filter(region => {
      const ids = [...region.querySelectorAll("[data-chatgpt-selection-conversation-id]")].map(node =>
        node.getAttribute("data-chatgpt-selection-conversation-id"));
      return ids.length && ids.every(owner => owner === id);
    });
    if (targets.length === 1) container = targets[0];
    if (!targets.length) container = turnContainer(doc, form, id);
  }
  if (!form && !container) return null;
  const target = container?.getAttribute("data-chatgpt-conversation-selection-target");
  // During navigation the old transcript can outlive its composer binding.
  // The typed composer still supports a draft-only rewrite.
  if (id && target && target !== id) container = undefined;
  const editors = formId ? [...form.querySelectorAll(EDITABLE)].filter(visible) : [];
  const sessionId = id || target || "";
  return { form, container, editor: editors.length === 1 ? editors[0] : null,
    source: "chatgpt", sessionId, anchor: container || form };
}
