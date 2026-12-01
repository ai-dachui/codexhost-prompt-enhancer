function clips(style) {
  return /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY);
}

// Use the same reading line for highlighting and jumping. A nested desktop
// transcript often occupies only part of the window.
export function readingFrame(region, editor, target) {
  if (!region) return null;
  const start=target && region.contains(target)?target.parentElement:region;
  return measureFrame(region,editor,start);
}

// The first virtualized row can be inside an offscreen clipped card. Only
// shared ancestors of the transcript rows can describe the whole list's end.
export function transcriptFrame(region, editor, items) {
  if(!region || !items.length)return null;
  let common=items.length>1?items[0].node:region;
  for(const {node} of items){
    if(!region.contains(node))return null;
    while(common!==region && !common.contains(node))common=common.parentElement;
  }
  return measureFrame(region,editor,common);
}

function measureFrame(region, editor, start) {
  const doc=region.ownerDocument, win=doc.defaultView;
  let top=0, bottom=win.innerHeight, scroller=null;
  for(let el=start;el && el!==doc.body && el!==doc.documentElement;el=el.parentElement){
    const style=win.getComputedStyle(el);
    if(!clips(style))continue;
    const box=el.getBoundingClientRect(), upper=box.top+el.clientTop;
    top=Math.max(top,upper);
    bottom=Math.min(bottom,upper+el.clientHeight);
    if(!scroller && el.scrollHeight>el.clientHeight+1 && style.overflowY!=="clip")scroller=el;
  }
  scroller??=doc.scrollingElement;
  if(!scroller || bottom<=top)return null;
  const style=win.getComputedStyle(scroller);
  top+=Number.parseFloat(style.scrollPaddingTop)||0;
  bottom-=Number.parseFloat(style.scrollPaddingBottom)||0;
  const dock=editor?.closest("form[data-chatgpt-composer],[data-codex-composer-root]");
  if(dock){
    const b=dock.getBoundingClientRect(),area=region.getBoundingClientRect();
    if(b.left<area.right && b.right>area.left && b.top>top && b.bottom>=bottom-2)bottom=Math.min(bottom,b.top);
  }
  // A sticky header can cover the top even when no scroll-padding was set.
  const bounds=region.getBoundingClientRect();
  const x=Math.min(win.innerWidth-1,Math.max(0,(Math.max(0,bounds.left)+Math.min(win.innerWidth,bounds.right))/2));
  for(const hit of doc.elementsFromPoint(x,Math.max(0,top+1))){
    if(hit.closest("[data-cx-host-widget]"))continue;
    for(let el=hit;el && el!==region && el!==doc.body;el=el.parentElement){
      if(!["sticky","fixed"].includes(win.getComputedStyle(el).position))continue;
      const b=el.getBoundingClientRect();
      if(b.top<=top+2 && b.bottom>top && b.bottom<top+(bottom-top)*0.4)top=b.bottom;
      break;
    }
  }
  if(bottom<=top)return null;
  const range=scroller.scrollHeight-scroller.clientHeight;
  const distanceToEnd=style.flexDirection==="column-reverse" && style.display.includes("flex")
    ? -scroller.scrollTop : range-scroller.scrollTop;
  return {scroller,top,bottom,line:top+Math.min(16,(bottom-top)/5),
    atEnd:range>2 && distanceToEnd<=2, atStart:range>2 && range-distanceToEnd<=2};
}

export function visualRows(items) {
  return items.map((item,i)=>({item,i,top:item.node.getBoundingClientRect().top}))
    .sort((a,b)=>a.top-b.top || a.i-b.i).map(({item})=>item);
}

export function readingKey(items, frame) {
  if(!frame)return null;
  let prior=null, next=null;
  for(const item of items){
    if(!item.node?.isConnected)continue;
    const b=item.node.getBoundingClientRect();
    if(b.bottom<=frame.top || b.top>=frame.bottom)continue;
    if(b.top<=frame.line+1 && (!prior || b.top>prior.top))prior={key:item.key,top:b.top};
    if(b.top>frame.line+1 && (!next || b.top<next.top))next={key:item.key,top:b.top};
  }
  return (prior??next)?.key;
}

export function revealStart(node, region, editor) {
  const frame=readingFrame(region,editor,node);
  if(!frame){node.scrollIntoView({block:"start",inline:"nearest"});return;}
  frame.scroller.scrollBy({top:node.getBoundingClientRect().top-frame.line,behavior:"instant"});
}
