import { plainText } from "../shared/context.mjs";
import { libraryError } from "../shared/prompt-library-ui.mjs";
import { trackSelectionPosition } from "./selection-position.mjs";

function selectedParts(selection, messages, doc) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return [];
  const range = selection.getRangeAt(0);
  const owner = node => messages.some(m => m.node.contains(node));
  if (!owner(range.startContainer) || !owner(range.endContainer)) return [];
  const skip = "button,[role=button],[hidden],[inert],[aria-hidden=true],[data-selection-actions],[data-code-block-controls]";
  for (const end of [range.startContainer,range.endContainer]) {
    if ((end.nodeType === 1 ? end : end.parentElement)?.closest(skip)) return [];
  }
  const parts = [];
  for (const m of messages) {
    if (!range.intersectsNode(m.node)) continue;
    const area = doc.createRange(); area.selectNodeContents(m.node);
    const slice = range.cloneRange();
    if (slice.compareBoundaryPoints(0,area)<0) slice.setStart(area.startContainer,area.startOffset);
    if (slice.compareBoundaryPoints(2,area)>0) slice.setEnd(area.endContainer,area.endOffset);
    const body = plainText(slice.cloneContents(), false);
    if (slice.collapsed || !body.trim()) continue;
    const prefix = area.cloneRange();
    prefix.setEnd(slice.startContainer,slice.startOffset);
    const offset=prefix.toString().length;
    const suffix=area.cloneRange();suffix.setStart(slice.endContainer,slice.endOffset);
    parts.push({ m, body, original: plainText(m.node, false), offset,before:prefix.toString().slice(-40),
      after:suffix.toString().slice(0,40),part: offset + ":" + slice.toString().length });
  }
  return parts;
}

export function mountCollection(root, area, app) {
  const doc = root.ownerDocument, view = doc.defaultView, { signal } = app;
  const listen = { signal };
  const star = doc.createElement("button");
  star.type = "button"; star.className = "pe-lib-star"; star.textContent = "☆ 存为提示词"; star.hidden = true;
  root.append(star);
  const position = trackSelectionPosition(star, signal);
  function hideStar() {
    frozen = null;
    star.hidden = true;
    position.clear();
  }
  area.innerHTML = '<div class="pe-actions"><button type="button" data-pick>从当前对话添加</button></div><section data-picking hidden><p>勾选消息，或划选其中的片段。</p><div data-choices></div><div data-staged></div><div class="pe-actions"><button type="button" data-save class="pe-primary"></button><button type="button" data-stop>取消</button></div></section>';
  const $ = key => area.querySelector("[data-" + key + "]");
  let frozen, mode = false, selected = new Map(), batchId, saving = false, frame;
  function reset() {
    hideStar(); mode = false; selected.clear(); batchId = null;
    $("picking").hidden = true; $("pick").hidden = false; $("staged").replaceChildren(); $("choices").replaceChildren();
  }
  function snapshot() {
    frame = 0;
    if (saving || signal.aborted) return;
    if (root.getRootNode().activeElement === star) return;
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed || !app.scope()) return hideStar();
    const surface = app.surface();
    if (!surface) return hideStar();
    const items = selectedParts(sel, surface.messages(), doc);
    if (!items.length) return hideStar();
    const range = sel.getRangeAt(0), rect = range.getBoundingClientRect();
    if (!rect.height || rect.bottom < 0 || rect.top > view.innerHeight) return hideStar();
    frozen = { surface, scope: app.scope(), items, op: crypto.randomUUID() };
    star.textContent = mode ? "＋ 加入待存" : "☆ 存为提示词";
    star.hidden = false;
    position.show(range);
  }
  function schedule() { if (!frame) frame = view.requestAnimationFrame(snapshot); }
  doc.addEventListener("selectionchange",schedule,listen);
  view.addEventListener("resize",schedule,listen);
  doc.addEventListener("scroll",schedule,{capture:true,signal});
  star.addEventListener("pointerdown",e=>e.preventDefault(),listen);
  function itemKey({ m, part }) { return JSON.stringify([m.key,part]); }
  function put(item) {
    for (const [key, old] of selected) if (old.m.key === item.m.key && (old.part==="whole" || item.part==="whole")) selected.delete(key);
    selected.set(itemKey(item),item);
    batchId = null;
  }
  function matches(surface) {
    const now=app.surface();
    return now && surface && now.container === surface.container && now.sessionId === surface.sessionId && now.source === surface.source;
  }
  function entries(items, surface) {
    return items.map(({m,body,offset,before,after},i)=>({itemKey:String(i),body,origin:{kind:"chat",source:surface.source,chatId:surface.sessionId,messageId:m.key,role:m.role,offset:offset??0,
      ...(before?{before}:{}),...(after?{after}:{})}}));
  }
  function validItems(items, surface, acceptUnmounted) {
    const current = new Map(surface.messages().map(m=>[m.key,m]));
    return items.every(({m,original})=>{
      const now=current.get(m.key);
      return now ? plainText(now.node,false)===original : acceptUnmounted && !m.node.isConnected;
    });
  }
  async function save(items, surface, operationId, scope, batch) {
    if (saving || !matches(surface) || scope!==app.scope() || !validItems(items,surface,batch)) {
      app.notify("选中内容已变化，请重新选择。"); return;
    }
    saving=true; star.disabled=true; $("save").disabled=true;
    try {
      const response=await app.api.backend.invoke("savePromptEntries",{operationId,scope,items:entries(items,surface)});
      if(signal.aborted || !matches(surface) || scope!==app.scope())return;
      if(!response.ok){app.notify(libraryError(response));return;}
      if(batch)reset(); else hideStar();
      app.notify("已存入提示词库 · "+items.length+" 条");
    } catch { app.notify("保存没有收到回执，可重新点击。"); }
    finally { saving=false;star.disabled=false;if(mode)render(); }
  }
  star.addEventListener("click",()=>{
    const pick=frozen;
    if(!pick || !matches(pick.surface) || pick.scope!==app.scope() || !validItems(pick.items,pick.surface,false)) {
      hideStar();return app.notify("选区已变化，请重新选择。");
    }
    if(mode || pick.items.length>1) {
      if (!mode) app.openCollection();
      pick.items.forEach(put); hideStar(); render();
    }
    else void save(pick.items,pick.surface,pick.op,pick.scope,false);
  },listen);
  function render() {
    const surface=app.surface(); if(!surface || !mode)return;
    const messages=surface.messages();
    $("choices").replaceChildren();
    for(const m of messages){
      const original=plainText(m.node,false);
      const value={m,body:original,original,part:"whole"};
      const label=doc.createElement("label"); label.className="pe-toggle";
      const box=doc.createElement("input");box.type="checkbox";box.checked=selected.has(itemKey(value));box.disabled=saving;
      box.onchange=()=>{ if(box.checked)put(value);else {selected.delete(itemKey(value));batchId=null;} render(); };
      label.append(box,doc.createTextNode((m.role==="user"?"我 · ":"助手 · ")+value.body.slice(0,90)));$("choices").append(label);
    }
    $("staged").replaceChildren();
    for(const [key,item] of selected) {
      const label=doc.createElement("label"); label.className="pe-toggle";
      const box=doc.createElement("input");box.type="checkbox";box.checked=true;box.disabled=saving;
      box.onchange=()=>{selected.delete(key);batchId=null;render();};
      label.append(box,doc.createTextNode(item.body.slice(0,150))); $("staged").append(label);
    }
    $("save").textContent="保存选中的 "+selected.size+" 条"; $("save").disabled=saving||!selected.size;
  }
  function start() {
    if(!app.surface())return app.notify("当前消息区域无法确认，可在提示词库手动添加。");
    mode=true; $("picking").hidden=false;$("pick").hidden=true;render();
  }
  $("pick").addEventListener("click",start,listen);
  $("stop").addEventListener("click",reset,listen);
  $("save").addEventListener("click",()=>{
    const surface=app.surface(); if(!surface||!selected.size)return;
    batchId??=crypto.randomUUID(); void save([...selected.values()],surface,batchId,app.scope(),true);
  },listen);
  doc.addEventListener("keydown",e=>{if(e.key==="Escape")hideStar();},listen);
  signal.addEventListener("abort",()=>{if(frame)view.cancelAnimationFrame(frame);star.remove();}, {once:true});
  return {start,reset, refresh(){if(mode&&!saving)render();}};
}
