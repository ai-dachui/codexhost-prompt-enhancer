define({ activate(api) {
  const doc=document, win=doc.defaultView, listen={signal:api.signal};
  let slot;
  function release(){slot?.remove();}
  win.addEventListener("cx-personal-prompt:dock",event=>{
    const d=event.detail;if(!d)return;
    if(d.release){release();return;}
    const {anchor,composer,width,height}=d;
    if(!(anchor instanceof win.HTMLElement)||!anchor.isConnected||!composer?.contains(anchor)||
      !composer.matches('form[data-chatgpt-composer],[data-codex-composer-root]')||
      !Number.isFinite(width)||width<16||width>320||!Number.isFinite(height)||height<12||height>100)return;
    if(!slot){slot=doc.createElement("span");slot.dataset.peSubmitSpace="";
      slot.setAttribute("aria-hidden","true");slot.style.cssText="display:inline-block;flex:0 0 auto;pointer-events:none;align-self:center";}
    if(slot.style.width!==width+"px")slot.style.width=width+"px";
    if(slot.style.height!==height+"px")slot.style.height=height+"px";
    if(slot.parentElement!==anchor.parentElement || slot.nextElementSibling!==anchor)api.dom.mount(slot,anchor,"before");
    d.slot=slot;
  },listen);
  win.addEventListener("cx-personal-prompt:open-thread",event=>{
    const d=event.detail;
    if(typeof d?.threadId!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(d.threadId))return;
    if(d.source==="codex"){d.result=api.navigate.openThread(d.threadId);return;}
    if(d.source!=="chatgpt")return;
    const links=[...doc.querySelectorAll('nav a[href],aside a[href],[role=navigation] a[href],[data-app-action-sidebar-scroll] a[href]')].filter(a=>{
      if(!a.getClientRects().length || a.closest('[hidden],[inert],[aria-hidden=true],[role=dialog]') ||
         a.hasAttribute("download") || (a.target && a.target!=="_self"))return false;
      const u=new URL(a.href,win.location.href);
      return u.protocol===win.location.protocol && u.host===win.location.host && !u.search && !u.hash &&
        u.pathname.replace(/\/$/,"")==="/c/"+d.threadId;
    });
    if(links.length===1){links[0].click();d.result=Promise.resolve();}
  },listen);
  win.dispatchEvent(new win.Event("cx-personal-prompt:dock-ready"));
  return release;
}});
