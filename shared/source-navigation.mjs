const REVEAL="cx-personal-prompt:reveal";
const OPEN_THREAD="cx-personal-prompt:open-thread";
const PENDING="cx-personal-prompt:pending-source";
const TTL=12000;
const localThread=id=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

// Scope the lookup to a single known message. Preserve punctuation in code.
export function sourceRange(node,quote,{offset,before="",after=""}={}) {
  const doc=node.ownerDocument;
  const walker=doc.createTreeWalker(node,4);
  const spans=[];
  let flat="",raw=0,lastBlock;
  for(let t=walker.nextNode();t;t=walker.nextNode()){
    const value=t.data, base=raw;
    raw+=value.length;
    if(t.parentElement?.closest("button,[role=button],script,style,[hidden],[inert],[aria-hidden=true]"))continue;
    const block=t.parentElement?.closest("p,li,div,pre,blockquote,h1,h2,h3,h4,h5,h6");
    if(flat && block!==lastBlock)flat+="\n";
    lastBlock=block;
    const start=flat.length;
    flat+=value;
    spans.push({t,start,end:flat.length,base});
  }
  function range(start,end){
    const a=spans.find(x=>x.start<=start&&x.end>start);
    const b=spans.find(x=>x.start<end&&x.end>=end);
    if(!a||!b)return null;
    const result=doc.createRange();
    result.setStart(a.t,start-a.start);result.setEnd(b.t,end-b.start);return result;
  }
  const matchesContext=i=>(!before || flat.slice(0,i).endsWith(before)) && (!after || flat.slice(i+quote.length).startsWith(after));
  const at=spans.find(x=>x.base<=offset&&offset<x.base+x.t.length);
  if(at){
    const start=at.start+offset-at.base;
    if(flat.startsWith(quote,start) && matchesContext(start))return range(start,start+quote.length);
  }
  const first=flat.indexOf(quote);
  if(first>=0){
    if(first===flat.lastIndexOf(quote))return range(first,first+quote.length);
    if(!before && !after)return null;
    let hit=-1;
    for(let i=first;i>=0;i=flat.indexOf(quote,i+1))if(matchesContext(i)){if(hit>=0)return null;hit=i;}
    return hit<0?null:range(hit,hit+quote.length);
  }
  // DOM block separators and rendered whitespace may differ. Require one
  // unique normalized occurrence and map its ends back to original text nodes.
  const needle=quote.trim().replace(/\s+/gu," ");
  if(!needle)return null;
  const positions=[],chars=[];
  for(let i=0;i<flat.length;i++){
    const ch=/\s/u.test(flat[i])?" ":flat[i];
    if(ch===" " && chars.at(-1)===" ")continue;
    positions.push(i);chars.push(ch);
  }
  const normalized=chars.join(""),i=normalized.indexOf(needle);
  return i>=0 && i===normalized.lastIndexOf(needle)?range(positions[i],positions[i+needle.length-1]+1):null;
}

export async function revealPromptSource(doc,entry,scope,hostTarget) {
  const win=doc.defaultView, origin=entry?.origin;
  if(origin?.kind!=="chat")return "这条提示词为手动创建。";
  const detail={entry,scope,result:null};
  win.dispatchEvent(new win.CustomEvent(REVEAL,{detail}));
  if(detail.result)return detail.result;
  if(hostTarget!=="desktop" || !["codex","chatgpt"].includes(origin.source)||!localThread(origin.chatId))return "请打开来源聊天后再定位，也可复制原句。";
  const open={threadId:origin.chatId,source:origin.source,result:null};
  const token=crypto.randomUUID();
  try {
    win.sessionStorage.setItem(PENDING,JSON.stringify({token,id:entry.id,scope,source:origin.source,chatId:origin.chatId,until:Date.now()+TTL}));
    win.dispatchEvent(new win.CustomEvent(OPEN_THREAD,{detail:open}));
    if(!open.result)throw Error();
    await open.result;
    win.dispatchEvent(new win.Event("cx-personal-prompt:check-source"));
    return "已请求打开来源会话，正在核对原句。";
  }catch{
    try{if(JSON.parse(win.sessionStorage.getItem(PENDING))?.token===token)win.sessionStorage.removeItem(PENDING);}catch{}
    return "无法打开来源会话，可复制原句。";
  }
}

export function mountSourceNavigation(doc,api,signal,app) {
  const win=doc.defaultView;
  let cleanup,timer,retry,checking=false;
  function highlight(range){
    cleanup?.();
    const el=range.startContainer.parentElement;
    el?.scrollIntoView({block:"center",inline:"nearest"});
    if(win.Highlight && win.CSS?.highlights){
      const name="cx-personal-prompt-source",sheet=new win.CSSStyleSheet();
      sheet.replaceSync("::highlight("+name+"){background:#ffe394;color:#252018}");
      doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,sheet];
      win.CSS.highlights.set(name,new win.Highlight(range));
      cleanup=()=>{win.CSS.highlights.delete(name);doc.adoptedStyleSheets=doc.adoptedStyleSheets.filter(x=>x!==sheet);};
    }else{
      const s=doc.getSelection();s.removeAllRanges();s.addRange(range);
      cleanup=()=>{if(s.rangeCount && s.getRangeAt(0)===range)s.removeAllRanges();};
    }
    clearTimeout(timer);timer=setTimeout(()=>{cleanup?.();cleanup=null;},8000);
  }
  function locate(entry,surface){
    const m=surface?.messages().find(m=>m.key===entry.origin.messageId&&m.role===entry.origin.role);
    if(!m)return "已打开来源会话，原消息尚未加载或已移除。";
    const range=sourceRange(m.node,entry.quote??entry.body,entry.origin);
    if(!range)return "原文已变化或有多处匹配，请核对原句。";
    if(!range.getClientRects().length)return "来源消息尚未显示，请回到对应聊天后定位。";
    app.close();highlight(range);return "已定位收藏时的原句。";
  }
  win.addEventListener(REVEAL,e=>{
    const d=e.detail,s=app.surface();
    if(d?.scope===app.scope()&&s?.source===d.entry?.origin?.source&&s?.sessionId===d.entry.origin.chatId){
      d.result=locate(d.entry,s);
    }
  },{signal});
  async function check(){
    if(checking||retry||signal.aborted)return;
    let p;
    try{p=JSON.parse(win.sessionStorage.getItem(PENDING));}catch{return;}
    if(!p)return;
    if(p.until<Date.now()){
      win.sessionStorage.removeItem(PENDING);
      if(app.scope()===p.scope)app.notify("未能在来源会话中定位到原句，可重新打开提示词核对。");
      return;
    }
    retry=setTimeout(()=>{retry=0;void check();},400);
    const s=app.surface();
    if(p.scope!==app.scope()||s?.source!==p.source||s.sessionId!==p.chatId||!s.container)return;
    checking=true;
    try{
      const r=await api.backend.invoke("getPromptEntry",{scope:p.scope,id:p.id});
      const now=app.surface();
      if(signal.aborted||p.scope!==app.scope()||now?.source!==p.source||now?.container!==s.container||now?.sessionId!==p.chatId||
        JSON.parse(win.sessionStorage.getItem(PENDING))?.token!==p.token)return;
      if(!r.ok||r.entry.origin.chatId!==p.chatId||r.entry.origin.source!==p.source){win.sessionStorage.removeItem(PENDING);return;}
      if(!now.messages().some(m=>m.key===r.entry.origin.messageId))return;
      win.sessionStorage.removeItem(PENDING);app.notify(locate(r.entry,now));
    }catch{}finally{checking=false;}
  }
  win.addEventListener("cx-personal-prompt:check-source",check,{signal});
  signal.addEventListener("abort",()=>{clearTimeout(timer);clearTimeout(retry);cleanup?.();},{once:true});
  return check;
}
