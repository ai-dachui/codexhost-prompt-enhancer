import { CHAT_TRANSCRIPT } from "../shared/chat-desktop.mjs";
import { fingerprint } from "./map-index.mjs";

const TIMELINE = '[data-thread-find-target="conversation"],[data-app-action-timeline-scroll]';
const EXCLUDE = 'button,[role="button"],[role="dialog"],nav,aside,form,[hidden],[inert],[aria-hidden="true"],[data-chatgpt-composer],[data-codex-composer-root]';
const HEADINGS = '[data-conversation-role="user"],[data-conversation-role="assistant"]';

export function regionAt(node) {
  return node?.closest?.(CHAT_TRANSCRIPT) || node?.closest?.(TIMELINE) || node?.closest?.('main,[role="main"]');
}

export function displayedChatRegions(doc, widgetHost) {
  const view = doc.defaultView;
  const boundIds=new Set([...doc.querySelectorAll('[data-above-composer-conversation-id^="chatgpt:"]')]
    .map(portal=>portal.getAttribute("data-above-composer-conversation-id").slice(8)));
  return [...doc.querySelectorAll(CHAT_TRANSCRIPT)].filter(region => {
    if (region.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"]')) return false;
    const id=region.getAttribute("data-chatgpt-conversation-selection-target");
    if(id && boundIds.size && !boundIds.has(id))return false;
    const rect = region.getBoundingClientRect();
    const left = Math.max(0,rect.left), right = Math.min(view.innerWidth,rect.right);
    const top = Math.max(0,rect.top), bottom = Math.min(view.innerHeight,rect.bottom);
    if (right<=left || bottom<=top) return false;
    // Rectangles may overlap during a desktop transition. Count a pane only
    // if it actually owns a point inside the clipped viewport.
    for (const x of [0.25,0.5,0.75]) {
      for (const y of [0.2,0.5,0.8]) {
        const hit = doc.elementsFromPoint(left+(right-left)*x,top+(bottom-top)*y)
          .find(element=>element!==widgetHost && !element.closest("[data-cx-host-widget]"));
        if (hit?.closest(CHAT_TRANSCRIPT)===region) return true;
      }
    }
    return false;
  });
}

function belongs(node, region) {
  const excluded=node.closest(EXCLUDE);
  return regionAt(node)===region && !(excluded && region.contains(excluded)) && node.getClientRects().length>0;
}

// These are ephemeral navigation locations, never history for the model.
// Native accessible role headings can exist even when there are no turn IDs.
export function mapLocations(region) {
  const headings = [...region.querySelectorAll(HEADINGS)].filter(node=>belongs(node,region));
  const rows = [];
  const occurrences=new Map();
  function add(node, identity, role, content) {
    const text=content.trim();
    if(!text)return;
    const attrs=["data-message-id","data-chatgpt-selection-message-id","data-history-message-id","data-chatgpt-conversation-turn-id","data-turn-key","data-chatgpt-search-unit-key","data-response-annotation-target"];
    let id;
    for(const attr of attrs){
      const holder=identity.closest("["+attr+"]") || node.closest("["+attr+"]");
      const value=holder && region.contains(holder) && holder.getAttribute(attr);
      if(value && value!=="true" && value!=="false"){id=[attr,value];break;}
    }
    // Use the whole rendered text for anonymous rows, including content
    // after a long shared introduction. Retain just a digest and excerpt.
    const hash=id ? undefined : fingerprint(text);
    const identityKey=JSON.stringify([role,id || [text.length,hash,text.slice(0,32)]]);
    const occurrence=occurrences.get(identityKey)||0;
    occurrences.set(identityKey,occurrence+1);
    rows.push({key:identityKey+":"+occurrence,node,role,text:text.slice(0,150),
      ...(!id && {identity,anonymousText:text,hash})});
  }
  if (headings.length) {
    const doc=region.ownerDocument;
    const walker=doc.createTreeWalker(region,doc.defaultView.NodeFilter.SHOW_ELEMENT | doc.defaultView.NodeFilter.SHOW_TEXT);
    for(const heading of headings) {
      walker.currentNode=heading;
      const pieces=[];let anchor,lastBlock;
      for(let n=walker.nextNode();n;n=walker.nextNode()) {
        if(n.nodeType===1 && n.matches(HEADINGS))break;
        if(n.nodeType!==3 || heading.contains(n) || !belongs(n.parentElement,region))continue;
        if(!n.data.trim()){if(anchor)pieces.push(" ");continue;}
        anchor??=n.parentElement;
        const block=n.parentElement.closest("p,div,li,pre,blockquote,article,h1,h2,h3,h4,h5,h6");
        if(lastBlock && block!==lastBlock)pieces.push(" ");
        lastBlock=block;
        pieces.push(n.data);
      }
      if(anchor)add(anchor,heading,heading.getAttribute("data-conversation-role"),pieces.join("").replace(/\s+/g," "));
    }
    if(rows.length)return rows;
  }
  const levels = [
    '[data-message-id][data-message-author-role],[data-chatgpt-selection-message-id]',
    '[data-user-message-bubble],[data-local-conversation-final-assistant],[data-markdown-text-style="assistant-message"]',
    '[data-response-annotation-target],[data-turn-key],[data-chatgpt-search-unit-key]',
    'article,h1,h2,h3,h4,h5,h6',
    'p,pre,blockquote',
  ];
  for(const selector of levels) {
    let last;
    for(const node of region.querySelectorAll(selector)) {
      if(last?.contains(node) || !belongs(node,region))continue;
      const text=(node.innerText||"").trim();
      if(!text)continue;
      const role=node.getAttribute("data-message-author-role") ||
        (node.hasAttribute("data-user-message-bubble")?"user":"turn");
      if(!["assistant","user","turn"].includes(role))continue;
      add(node,node,role,text);last=node;
    }
    if(rows.length)break;
  }
  return rows;
}
