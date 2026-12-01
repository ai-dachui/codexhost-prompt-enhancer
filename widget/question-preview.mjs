// Read only the tooltip described by the marker the user is inspecting.
// The native renderer can fill it asynchronously, including for older prompts.
function describedPreview(button) {
  for(const id of (button.getAttribute("aria-describedby")||"").split(/\s+/)){
    if(!id)continue;
    const tip=button.ownerDocument.getElementById(id);
    const label=tip?.getAttribute("aria-labelledby");
    if(!tip || (label && !label.split(/\s+/).includes(button.id)))continue;
    const card=tip.matches("[data-thread-user-message-navigation-tooltip-preview]")?tip:
      tip.querySelector("[data-thread-user-message-navigation-tooltip-preview]");
    if(!card || card.querySelector('[role="status"]'))continue;
    const heading=card.firstElementChild;
    if(!heading)continue;
    const labelNode=heading.querySelector("span.truncate,span.line-clamp-1") || heading;
    const copy=labelNode.cloneNode(true);
    for(const control of copy.querySelectorAll("button,svg,[aria-hidden=true]"))control.remove();
    const question=(copy.textContent||"").trim().slice(0,420);
    if(!question)continue;
    const body=card.querySelector(".line-clamp-3,[data-markdown-text-style]") || heading.nextElementSibling;
    const answer=(body?.innerText||body?.textContent||"").trim().replace(/\n{3,}/g,"\n\n").slice(0,700);
    return {question,answer};
  }
  return null;
}

export function createQuestionPreview(doc, changed) {
  const win=doc.defaultView;
  let active=null, cache=new WeakMap(), timer, dispatched=false, requested=false, revision=0;
  function pointer(button,type){
    const b=button.getBoundingClientRect();
    button.dispatchEvent(new win.PointerEvent(type,{bubbles:true,pointerType:"mouse",isPrimary:true,
      relatedTarget:type==="pointerover"?null:doc.body,clientX:b.left+b.width/2,clientY:b.top+b.height/2}));
  }
  function finish() {
    win.clearTimeout(timer);
    if(dispatched && active?.node.isConnected && !active.node.matches(":hover,:focus"))pointer(active.node,"pointerout");
    dispatched=false;
  }
  function clear(resetCache=false) {
    revision++;finish();active=null;requested=false;
    if(resetCache)cache=new WeakMap();
  }
  function select(row,requestNative=true) {
    if(active?.key===row.key && active.node===row.node && (requested || !requestNative))return;
    clear();
    active=row;requested=requestNative;
    const ticket=revision, button=row.node;
    const known=cache.get(button);
    if(known?.key===row.key){changed(row,known,"ready");return;}
    const local={question:row.hasExcerpt?row.text:"",answer:row.answer||""};
    if(local.question && local.answer){changed(row,local,"ready");return;}
    if(!requestNative){changed(row,local,"idle");return;}
    changed(row,local,"loading");
    const valid=()=>ticket===revision && button.isConnected &&
      "rail:"+button.getAttribute("data-thread-user-message-navigation-item-id")===row.key;
    let tries=0;
    const read=()=>{
      if(!valid()){if(ticket===revision)clear();return;}
      const info=describedPreview(button);
      if(info){
        cache.set(button,{...info,key:row.key});finish();changed(row,info,"ready");return;
      }
      if(++tries<80){timer=win.setTimeout(read,90);return;}
      finish();changed(row,local,"unavailable");
    };
    // Brief pointer transit across markers should not start a host lookup.
    timer=win.setTimeout(()=>{
      if(!valid())return;
      if(!describedPreview(button)){dispatched=true;pointer(button,"pointerover");}
      read();
    },100);
  }
  return {select,clear};
}
