// Merge a rendered window into the navigation history of one conversation.
// Unmounted entries retain only a key, role and excerpt, never their DOM nodes.
export function fingerprint(text, length=text.length) {
  let hash=2166136261;
  for(let i=0;i<length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return hash;
}

export function createMapIndex() {
  let owner, order=[], entries=new Map(), previousNodes=new WeakMap();
  let measured=new Map(), coordinateSpace, extent;
  let terminal=[];
  function reset() {
    owner=undefined; order=[]; entries.clear(); previousNodes=new WeakMap();
    measured.clear();coordinateSpace=extent=undefined;terminal=[];
  }
  function update(nextOwner, visible, upwards, frame) {
    if(nextOwner==null)return {rows:[],loaded:0};
    if(owner!==nextOwner){reset(); owner=nextOwner;}
    const live=new Map(), currentNodes=new WeakMap(), renamed=new Map();
    const visibleKeys=new Set(visible.map(item=>item.key));
    for(const {key,role,text,node,identity,anonymousText,hash} of visible){
      if(anonymousText!==undefined){
        const old=previousNodes.get(identity);
        if(old && old.role===role && !visibleKeys.has(old.key) && !entries.has(key) &&
          anonymousText.length>old.length && fingerprint(anonymousText,old.length)===old.hash) {
          renamed.set(old.key,key);
        }
        currentNodes.set(identity,{key,role,length:anonymousText.length,hash});
      }
      live.set(key,{key,role,text,node});
    }
    previousNodes=currentNodes;
    if(renamed.size){
      order=order.map(key=>renamed.get(key)??key);
      terminal=terminal.map(key=>renamed.get(key)??key);
      for(const [old,key] of renamed){entries.delete(old);measured.delete(old);entries.set(key,live.get(key));}
    }
    const keys=[...live.keys()];
    const scroller=frame?.scroller;
    const last=live.get(keys.at(-1)), first=live.get(keys[0]);
    const atEnd=last && frame?.atEnd && last.node.getBoundingClientRect().top<frame.bottom+2;
    const atStart=first && frame?.atStart && first.node.getBoundingClientRect().bottom>frame.top-2;
    if(coordinateSpace!==scroller || extent!==scroller?.scrollHeight)measured.clear();
    coordinateSpace=scroller;extent=scroller?.scrollHeight;
    if(scroller){
      const offset=scroller.scrollTop-(scroller===scroller.ownerDocument.scrollingElement?0:scroller.getBoundingClientRect().top);
      for(const [key,row] of live)measured.set(key,offset+row.node.getBoundingClientRect().top);
    }
    let pending=[], hasOverlap=false;
    const before=new Map();
    for(const key of keys){
      if(entries.has(key)){
        hasOverlap=true;
        if(pending.length){before.set(key,pending);pending=[];}
      }else pending.push(key);
    }
    if(hasOverlap){
      // A virtualizer may recycle or visually reverse rows. For keys we can
      // measure now, their live screen order supersedes an older scan.
      const overlap=keys.filter(key=>entries.has(key));
      let position=0;
      order=order.map(key=>live.has(key)?overlap[position++]:key);
      const merged=[];
      const lastOverlap=keys[keys.length-pending.length-1];
      for(const key of order){
        for(const newKey of before.get(key)||[])merged.push(newKey);
        merged.push(key);
        // New rows following the last visible overlap belong here, even
        // if there are unloaded later entries beyond this window.
        if(key===lastOverlap)for(const newKey of pending)merged.push(newKey);
      }
      order=merged;
    }else if(keys.length){
      const firstY=measured.get(keys[0]),lastY=measured.get(keys.at(-1));
      // Recovered pages can arrive while scrollTop stays fixed. Prefer their
      // measured interval when it fits a gap in the same scroll coordinate space.
      const comparable=firstY!==undefined && order.length && order.every(k=>measured.has(k)) &&
        order.every(k=>measured.get(k)<firstY || measured.get(k)>lastY);
      let at=upwards?0:order.length;
      if(comparable){
        const after=order.findIndex(k=>measured.get(k)>lastY);
        at=after===-1?order.length:after;
      }
      // When history is prepended, scroll anchoring may increase scrollTop.
      // A disjoint window must not displace an already witnessed final window.
      if(atEnd)at=order.length;
      else if(atStart)at=0;
      else if(terminal.length){
        const boundary=order.indexOf(terminal[0]);
        if(boundary>=0)at=Math.min(at,boundary);
      }
      order=[...order.slice(0,at),...keys,...order.slice(at)];
    }
    const previousEnd=terminal.at(-1);
    const extendsEnd=previousEnd && live.has(previousEnd) && keys.at(-1)!==previousEnd;
    if(atEnd || (extendsEnd && !atStart)){
      // Repair stale guesses on revisiting the bottom, including a scan that
      // contains zero new keys. Keep unloaded gaps between proven live anchors.
      const end=order.indexOf(keys.at(-1));
      let start=end;
      while(start>0 && live.has(order[start-1]))start--;
      terminal=order.slice(start,end+1);
      if(end<order.length-1)order=[...order.slice(0,start),...order.slice(end+1),...terminal];
    }
    for(const [key,row] of live)entries.set(key,{key,role:row.role,text:row.text.slice(0,150)});
    return {rows:order.map(key=>live.get(key)||entries.get(key)),loaded:live.size};
  }
  return {update,reset};
}
