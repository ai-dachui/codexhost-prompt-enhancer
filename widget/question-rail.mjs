const LIST = "[data-thread-user-message-navigation-rail-list]";
const ITEM = "button[data-thread-user-message-navigation-item-id]";
const UNIT = "[data-content-search-unit-key]";
const TIMELINE = "[data-app-action-timeline-scroll]";

// The desktop rail renders one accessible button per user prompt, including
// prompts outside the virtualized transcript. Its item id is a content-search unit key.
export function questionRail(doc, container, chosen) {
  if (!container && !chosen) return null;
  const rails = [...doc.querySelectorAll(LIST)].filter(rail => rail.isConnected &&
    !rail.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"]') &&
    rail.getClientRects().length && doc.defaultView.getComputedStyle(rail).visibility !== "hidden" &&
    rail.getBoundingClientRect().right>0 && rail.getBoundingClientRect().left<doc.defaultView.innerWidth);
  if (!rails.length) return null;
  const units = new Map();
  const boundary=container?.matches(TIMELINE)?TIMELINE:container?.matches("[data-chatgpt-conversation-selection-target]")?"[data-chatgpt-conversation-selection-target]":null;
  for (const node of container?.querySelectorAll(UNIT)||[]) {
    if(boundary && node.closest(boundary)!==container)continue;
    if(node.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"]'))continue;
    const bubble = node.closest("[data-user-message-bubble]") || node.querySelector("[data-user-message-bubble]");
    units.set(node.getAttribute("data-content-search-unit-key"),bubble);
  }
  const scroll=container?.closest(TIMELINE) || container;
  const parent=scroll?.parentElement;
  const matches=[];
  for (const rail of rails) {
    if(chosen && rail!==chosen)continue;
    const railScroll=rail.closest(TIMELINE);
    const foreign=railScroll && railScroll!==scroll && !container?.contains(railScroll);
    if(foreign && !chosen)continue;
    const buttons=[...rail.querySelectorAll(ITEM)].filter(b=>b.closest(LIST)===rail);
    if (!buttons.length) continue;
    const nearby=parent && parent!==doc.body && parent!==doc.documentElement &&
      parent.contains(rail) && parent.querySelectorAll(TIMELINE).length===1;
    const matchedUnit=buttons.some(b=>units.has(b.getAttribute("data-thread-user-message-navigation-item-id")));
    const bound=!foreign && Boolean(container?.contains(rail) || nearby || matchedUnit);
    if(!bound && !chosen)continue;
    const seen=new Set(), rows=[];
    for(const button of buttons){
      const id=button.getAttribute("data-thread-user-message-navigation-item-id");
      if(!id || seen.has(id))continue;
      seen.add(id);
      const accessible=button.getAttribute("aria-label")||"";
      const number=accessible.normalize("NFKC").match(/\d+/g);
      const ordinal=number?.length===1 && Number(number[0])>0 ? Number(number[0]) : rows.length+1;
      const bubble=bound ? units.get(id) : null;
      const text=bubble?.innerText.trim().slice(0,150) || button.title.trim();
      const turn=bubble?.closest("[data-turn-key],[data-chatgpt-conversation-turn-id],[data-virtualized-turn]");
      const answer=turn?.querySelector('[data-local-conversation-final-assistant],[data-message-author-role="assistant"]')?.innerText.trim().slice(0,700);
      rows.push({key:"rail:"+id,role:"user",node:button,text:text || "第 "+ordinal+" 条提问",
        ordinal,answer,hasExcerpt:!!text,nativeCurrent:button.getAttribute("aria-current")==="true"});
    }
    if(rows.length)matches.push({element:rail,rows,bound});
  }
  return matches.length===1 ? matches[0] : null;
}
