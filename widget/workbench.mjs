import { workbenchSurface } from "../shared/context.mjs";
import { readDraft } from "../shared/draft.mjs";
import { mountPromptPicker } from "./prompt-picker.mjs";
import { libraryError } from "../shared/prompt-library-ui.mjs";
import { mountCollection } from "./collection.mjs";

import { prepareInsertion } from "./insert.mjs";
import { mountManualEnhance } from "./manual-enhance.mjs";
import { mountSourceNavigation } from "../shared/source-navigation.mjs";
import { displayedChatRegions, mapLocations, regionAt } from "./map-region.mjs";
import { createMapIndex } from "./map-index.mjs";
import { questionRail } from "./question-rail.mjs";
import { createQuestionPreview } from "./question-preview.mjs";
import { readingKey, revealStart, transcriptFrame, visualRows } from "./reading-position.mjs";
import { railGlyph, toolIcon } from "../shared/rail.mjs";

export function mountWorkbench(root, api, signal, editorFor, composing, busy, enhanceOptions) {
  const doc=root.ownerDocument, win=doc.defaultView, listen={signal};
  const hasMap=api.hostTarget==="desktop";
  const toolsByTab={library:"提示词库",...(hasMap?{chat:"小地图"}:{}),settings:"增强选项"};
  const shell=doc.createElement("section");
  shell.className="pe pe-workbench";
  shell.innerHTML=`
    <button type="button" class="pe-wb-launcher pe-rail-tools" data-wb="toggle" aria-label="聊天工具" title="聊天工具" aria-expanded="false" aria-controls="pe-chat-tools"><span aria-hidden="true"></span>${railGlyph.tools}</button>
    <section class="pe-wb-panel" id="pe-chat-tools" data-wb="panel" aria-label="聊天工具" hidden>
      <header class="pe-tool-head"><button type="button" data-wb="back" aria-label="返回上一级">‹</button><strong data-wb="heading">聊天工具</strong><small data-wb="total"></small>
        <button type="button" data-wb="pin" aria-label="固定工具" hidden>${toolIcon("pin")}</button><button type="button" data-wb="close" aria-label="关闭聊天工具">×</button></header>
      <div class="pe-tool-content"><nav data-pane-wb="home" aria-label="聊天工具">
        <button type="button" data-wb="run" hidden>${railGlyph.enhance}Prompt 增强</button>
        <button type="button" data-wb="restore-result" hidden>恢复原文</button>
        <button type="button" data-wb="show-result" hidden>查看本次增强结果</button>
        ${Object.entries(toolsByTab).map(([tab,label])=>'<button type="button" data-tab-wb="'+tab+'">'+toolIcon(tab)+label+'<span>›</span></button>').join("")}
      </nav>
      <section data-pane-wb="settings" hidden><div data-rail-options><div></div></div><details data-wb="manual" class="pe-fold" hidden></details></section>
      <section data-pane-wb="library"></section>
      <section data-pane-wb="chat" hidden>
        <div class="pe-map-views" role="group" aria-label="导航视图">
          <button type="button" data-map-view="questions" hidden>提问</button><button type="button" data-map-view="messages">消息</button><button type="button" data-map-view="bookmarks">书签 <span data-wb="mark-count">0</span></button>
        </div><small data-wb="coverage" role="status"></small>
        <div class="pe-map-body" data-wb="map-body"><div data-wb="anchors"></div>
          <article class="pe-turn-card" id="pe-map-preview" data-wb="preview-card" aria-label="内容预览" hidden>
            <header><small data-wb="preview-label"></small><button type="button" class="pe-bookmark" data-wb="preview-mark"></button></header>
            <strong data-wb="preview-question"></strong><p data-wb="preview-answer"></p>
            <button type="button" data-wb="preview-jump">跳回原文 ↗</button>
          </article></div><small data-wb="mark-empty" hidden>还没有书签。点击条目右侧的书签图标即可保存。</small>
        <button type="button" data-wb="choose-region" hidden>点选聊天正文</button><button type="button" data-wb="choose-rail" hidden>连接左侧提问刻度</button><details data-wb="diagnostics" hidden><summary>查看识别信息</summary><small data-wb="markers"></small></details>
        <details class="pe-map-options" data-wb="options"><summary>更多工具</summary><div data-wb="capture"></div><details class="pe-wb-meter"><summary>Token 估算</summary>
        <button type="button" data-wb="count">估算已读正文 Token</button>
        <label>自设预算<input type="number" min="1" max="10000000" value="32000" data-wb="budget"></label>
        <p data-wb="meter"></p></details></details></section>

      </div><button type="button" data-wb="undo" hidden>撤销插入</button>
    </section>
    <p role="status" data-wb="notice" hidden></p>`;
  root.append(shell);
  const launcher=shell.querySelector('[data-wb="toggle"]');
  const $=key=>key==="toggle"?launcher:shell.querySelector('[data-wb="'+key+'"]');
  const pane=key=>shell.querySelector('[data-pane-wb="'+key+'"]');
  let scope="", current, observed, tab="home", observedItems=[], caret, insertion, undo, toast, timer, marks=[], counting=false;
  let pinned="",childView=false,shortcutChanged,runFromMenu,opener=launcher,needsFallback=false;
  let generation=0, statsEpoch=0, watch, scrollTarget, renderFrame;
  let chosenRegion, mapRegion, mapOwner, choosing=false, mapWatch;
  let rail=null, chosenRail=null, mapView="auto", markOwner, markRevision=0;
  let coverageText="", labelOwner, previewCache=new Map(), localMarks=new WeakMap();
  let inspecting, inspectedText, lastPointer, followReading=true, browsing=false;
  let tickNumbers=new Map(), loadedCount=0;
  const preview=createQuestionPreview(doc,(row,detail,state)=>{
    if(inspecting?.key!==row.key || $("panel").hidden)return;
    inspectedText=detail.question||"";
    $("preview-question").textContent=detail.question || (state==="loading"?"正在读取提问…":state==="idle"?"悬停查看提问":"此条提问暂无文字预览");
    $("preview-answer").textContent=detail.answer || (state==="loading"?"正在读取回答…":state==="idle"?"":"暂无回答摘要");
    if(detail.question && rail?.bound)previewCache.set(row.key,detail.question);
  });
  function clearPreview() {
    preview.clear(true);inspecting=null;inspectedText="";lastPointer=null;browsing=false;$("preview-card").hidden=true;
  }
  function previewMarkState(row) {
    const button=$("preview-mark"),saved=marks.some(mark=>mark.messageId===row.key);
    button.disabled=!markOwner;button.setAttribute("aria-pressed",String(saved));
    button.setAttribute("aria-label",saved?"移除书签":"添加书签");button.title=button.getAttribute("aria-label");
  }
  function inspectRow(row,requestNative=true) {
    if(!row)return;
    const native=$("map-body").dataset.view==="questions";
    $("preview-card").hidden=false;
    const ticks=$("map-body").hasAttribute("data-ticks");
    for(const entry of $("anchors").children){
      const selected=entry.dataset.key===row.key;
      entry.toggleAttribute("data-inspected",selected);
      if(ticks){
        entry.firstElementChild.tabIndex=selected?0:-1;
        entry.firstElementChild.setAttribute("aria-pressed",String(selected));
      }
    }
    const same=inspecting?.key===row.key && inspecting.node===row.node;
    inspecting=row;previewMarkState(row);
    const number=tickNumbers.get(row.key);
    const role=row.role==="user"?"你的提问":row.role==="assistant"?"助手回复":"对话位置";
    const title=native?"提问 "+row.ordinal:!ticks?role:isCodexMap()?"提问 "+number:"消息 "+number+" · "+role;
    $("preview-label").textContent=title+(row.node?"":" · 待加载");
    $("preview-jump").disabled=!row.node;
    if(native){if(!same)inspectedText="";preview.select(row,requestNative);return;}
    preview.clear();inspectedText=row.text;
    const turn=row.node?.closest("[data-turn-key],[data-chatgpt-conversation-turn-id],[data-virtualized-turn]");
    const pair=turn && observedItems.find(item=>item.node && item.role!==row.role &&
      (item.role==="user" || item.role==="assistant") && turn.contains(item.node));
    const position=observedItems.findIndex(item=>item.key===row.key);
    const next=observedItems[position+1], previous=observedItems[position-1];
    const question=row.role==="assistant" && (pair?.role==="user"?pair:
      row.node && previous?.node && previous.role==="user" && !turn?previous:null);
    const reply=row.role==="user" && (pair?.role==="assistant"?pair:
      next?.node && next.role==="assistant" && !turn?next:null);
    $("preview-question").textContent=(question || row).text.slice(0,240);
    $("preview-answer").textContent=reply?reply.text.slice(0,500):question?row.text.slice(0,500):"";
  }
  $("preview-mark").onclick=()=>{
    if(inspecting)void bookmark({...inspecting,text:inspectedText||inspecting.text},!marks.some(b=>b.messageId===inspecting.key));
  };
  $("preview-jump").onclick=()=>{if(inspecting)jump(inspecting);};
  let tracking=false, upwards=false;
  const index=createMapIndex(), scrollPositions=new WeakMap();
  function scheduleScan() {
    if(timer || signal.aborted)return;
    timer=setTimeout(()=>{timer=0;if(!sync(false))scan();},100);
  }
  function stopTimer(){clearTimeout(timer);timer=0;}
  function onScroll(event) {
    if(!tracking || event.composedPath().includes(root))return;
    const region=mapRegion || current?.container;
    const target=event.target===doc ? doc.scrollingElement : event.target;
    if(!target?.contains || (region && !region.contains(target) && !target.contains(region)))return;
    const top=target.scrollTop, old=scrollPositions.get(target);
    if(old!==undefined && old!==top)upwards=top<old;
    scrollPositions.set(target,top);
    followReading=true;browsing=false;scheduleScan();highlight();
  }
  doc.addEventListener("scroll",onScroll,{capture:true,passive:true,signal});
  win.addEventListener("resize",()=>{if(tracking)scheduleScan();},listen);
  doc.addEventListener("load",event=>{
    if(tracking && (mapRegion||current?.container)?.contains(event.target))scheduleScan();
  },{capture:true,signal});
  $("anchors").addEventListener("wheel",()=>{followReading=false;},{passive:true,signal});
  $("anchors").addEventListener("keydown",event=>{
    if(!$("map-body").hasAttribute("data-ticks"))return;
    const buttons=[...$("anchors").children].map(row=>row.firstElementChild);
    const i=buttons.indexOf(event.target);
    if(i<0)return;
    const dest={ArrowUp:i-1,ArrowDown:i+1,Home:0,End:buttons.length-1}[event.key];
    if(dest===undefined)return;
    event.preventDefault();followReading=false;
    buttons[Math.min(buttons.length-1,Math.max(0,dest))].focus({preventScroll:true});
    const list=$("anchors"), box=list.getBoundingClientRect(), target=list.getRootNode().activeElement.getBoundingClientRect();
    if(target.top<box.top || target.bottom>box.bottom)list.scrollTop+=target.top-box.top;
  },listen);
  const counts=new Map();
  function surface(){return workbenchSurface(doc,editorFor(),api.hostTarget);}
  function isCodexMap(){
    return current?.source==="codex" && (!mapRegion || mapRegion===current.container) &&
      !mapRegion?.closest("[data-chatgpt-conversation-selection-target]");
  }
  function readingEditor(){return mapRegion && mapRegion!==current?.container?null:editorFor();}
  function notify(text) {
    if(signal.aborted)return;
    clearTimeout(toast);$("notice").textContent=text;$("notice").hidden=!text;
    if(text) toast=setTimeout(()=>{$("notice").hidden=true;},4000);
  }
  function openCollection() {
    open("chat");
    $("options").open=true;
    collection.start();
  }
  const app={api,signal,scope:()=>scope,surface,notify,openCollection};
  const checkSource=mountSourceNavigation(doc,api,signal,{scope:()=>scope,surface,notify,close});
  const manual=mountManualEnhance($("manual"),api,signal);
  const library=mountPromptPicker(pane("library"),api,signal,{
    collect:openCollection,
    header:(label,count,child)=>{if(tab==="library")header(label,count,child);},
    label:()=>insertion?.label,
    async apply(text){
      const target=insertion;
      if(!target||busy())return {ok:false,message:"当前草稿不可写，请复制正文。"};
      const prior=generation;
      const applied=await target.apply(text);
      if(!applied||prior!==generation||signal.aborted){applied?.dispose();return {ok:false,message:"无法确认写入位置，请核对草稿或复制正文。"};}
      undo?.dispose();undo=applied;$("undo").hidden=false;
      target.dispose();insertion=null;
      return {ok:true,message:"已插入草稿。"};
    },
  });
  const collection=mountCollection(root,$("capture"),app);
  const captureButton=library.captureButton;

  function forget(keepIndex=false) {
    clearPreview();followReading=true;
    chosenRegion=mapRegion=null;mapWatch?.disconnect();choosing=false;
    rail=chosenRail=null;previewCache.clear();labelOwner=undefined;markOwner=undefined;markRevision++;mapView="auto";
    if(!keepIndex)localMarks=new WeakMap();
    if(!keepIndex){$("options").open=false;$("count").closest("details").open=false;}
    if(!keepIndex){index.reset();tracking=false;upwards=false;}
    insertion?.dispose();undo?.dispose();insertion=undo=caret=null;
    $("undo").hidden=true;
    collection.reset(); counts.clear();marks=[];statsEpoch++; counting=false;$("count").disabled=false;
    $("meter").textContent="";generation++;
    manual.reset();
  }
  function captureCaret() {
    const editor=editorFor(),sel=doc.getSelection();
    if (!editor || doc.activeElement!==editor || !sel?.rangeCount || !editor.contains(sel.getRangeAt(0).commonAncestorContainer))return;
    caret={editor,range:sel.getRangeAt(0).cloneRange(),text:readDraft(editor,api.hostTarget),url:doc.location.href};
  }
  doc.addEventListener("pointerdown",e=>{if(e.composedPath().includes(root))captureCaret();}, {capture:true,signal});
  doc.addEventListener("selectionchange",captureCaret,listen);
  function bindInsert() {
    insertion?.dispose();insertion=null;
    const editor=editorFor();
    if(!editor||busy())return;
    const target=api.hostTarget, origin=surface(), url=doc.location.href, gen=generation;
    if(!origin?.form || origin.editor!==editor)return;
    const boundRoot=origin?.form;
    const savedPortal=boundRoot?.querySelector("[data-above-composer-conversation-id]")?.getAttribute("data-above-composer-conversation-id");
    const same=()=>{
      if(busy()||!editor.isConnected||editor!==editorFor()||generation!==gen||doc.location.href!==url ||
        savedPortal!==boundRoot?.querySelector("[data-above-composer-conversation-id]")?.getAttribute("data-above-composer-conversation-id"))return false;
      const next=surface();
      return !!next && next.form===boundRoot && next.source===origin.source &&
        next.sessionId===origin.sessionId && next.container===origin.container;
    };
    const range=caret?.editor===editor && caret.text===readDraft(editor,target)&&caret.url===url ? caret.range : null;
    insertion=prepareInsertion(editor,target,range,signal,same,composing);
  }
  function bookmarkTarget() {
    if(rail && !rail.bound && mapView!=="messages")return {key:rail.element};
    const source=mapRegion?.hasAttribute("data-chatgpt-conversation-selection-target")?"chatgpt":current?.source;
    const chatId=(mapRegion && mapOwner) || ((!mapRegion || mapRegion===current?.container) && current?.sessionId);
    if(scope && source && chatId && chatId!=="new" && !chatId.startsWith("draft-"))return {scope,source,chatId,key:JSON.stringify([scope,source,chatId])};
    return {key:mapRegion||current?.container};
  }
  async function loadMarks() {
    const target=bookmarkTarget(), revision=++markRevision;
    if(markOwner!==target.key){
      markOwner=target.key;marks=typeof markOwner==="object" && markOwner ? localMarks.get(markOwner)||[] : [];
    }
    if(!target.chatId)return;
    try {
      const reply=await api.backend.invoke("getLocalWorkbench",{scope});
      if(revision!==markRevision||target.key!==bookmarkTarget().key||signal.aborted||!reply.ok)return;
      marks=(reply.bookmarks||[]).filter(b=>b.chatId===target.chatId&&b.source===target.source);
      paint();
    } catch {if(revision===markRevision) notify("书签读取失败。");}
  }
  function jump(message) {
    if(message.ordinal){
      const updated=questionRail(doc,mapRegion||surface()?.container,chosenRail);
      const item=updated?.rows.find(row=>row.key===message.key);
      if(!item || doc.location.href!==lastUrl || updated.element!==rail?.element || !sameChat(surface(),current)){
        scan(true);notify("提问索引已变化，请重新选择。");return;
      }
      close();item.node.click();return;
    }
    if(!message.node){notify("该位置已记录。滚动加载这段对话后即可跳转。");return;}
    if(mapRegion) {
      const owner=mapRegion.getAttribute("data-chatgpt-conversation-selection-target");
      const fresh=mapLocations(mapRegion).find(item=>item.key===message.key);
      if(doc.location.href!==lastUrl || owner!==mapOwner || fresh?.node!==message.node || !message.node.isConnected || regionAt(message.node)!==mapRegion){
        scan();notify("聊天内容已更新，请重新选择。");return;
      }
      const targetRegion=mapRegion;
      close();revealStart(message.node,targetRegion,readingEditor());return;
    }
    const here=surface();
    if(!sameChat(here,current)){sync();return;}
    const messages=here?.messages() || [];
    const target=(here?.navigation?.(messages) || messages).find(m=>m.key===message.key &&
      (here.sessionId || m.node===message.node));
    if(!target){notify("该消息尚未加载，滚动加载后可定位。");return;}
    close();
    $("toggle").focus({preventScroll:true});
    revealStart(target.node,here.container,editorFor());
  }
  async function bookmark(message, save) {
    const s=surface(), gen=generation;
    const target=bookmarkTarget();
    if(!scope||!target.key||target.key!==markOwner||!sameChat(s,current)||doc.location.href!==lastUrl)return;
    if(mapRegion && (!mapRegion.isConnected || mapRegion.getAttribute("data-chatgpt-conversation-selection-target")!==mapOwner))return;
    if(!target.chatId){
      marks=marks.filter(m=>m.messageId!==message.key);
      if(save)marks.push({messageId:message.key,caption:message.text.slice(0,120)});
      localMarks.set(target.key,marks);paint();return;
    }
    const reply=await api.backend.invoke("setMessageBookmark",{scope,source:target.source,chatId:target.chatId,messageId:message.key,
      caption:message.text.slice(0,120),saved:save}).catch(()=>null);
    if(gen!==generation||target.key!==bookmarkTarget().key||signal.aborted)return;
    if(!reply?.ok)return notify(libraryError(reply));
    await loadMarks();
  }
  function readingLocation() {
    const live=observedItems.filter(item=>item.node?.isConnected);
    const key=readingKey(live,transcriptFrame(mapRegion||current?.container,readingEditor(),live));
    if(!key || !isCodexMap())return key;
    // Reading an answer still belongs to its preceding prompt in Codex.
    for(let i=observedItems.findIndex(item=>item.key===key);i>=0;i--){
      if(observedItems[i].role==="user")return observedItems[i].key;
    }
    return null;
  }
  function highlight() {
    if(renderFrame || tab!=="chat" || $("panel").hidden) return;
    renderFrame=win.requestAnimationFrame(()=>{
      renderFrame=0;
      const key=readingLocation();
      const list=$("anchors");let first;
      for(const row of list.children) {
        const active=row.dataset.nativeCurrent==="true" || row.dataset.key===key;
        row.firstElementChild.setAttribute("aria-current", active ? "location" : "false");
        if(active && !first)first=row;
      }
      if(first && followReading && !browsing && !list.matches(":hover,:focus-within")){
        const bounds=list.getBoundingClientRect(), row=first.getBoundingClientRect();
        if(row.top<bounds.top || row.bottom>bounds.bottom)list.scrollTop+=row.top-bounds.top-(list.clientHeight-row.height)/2;
        if(!browsing && !$("preview-card").matches(":hover,:focus-within") && $("map-body").dataset.view!=="bookmarks"){
          const source=$("map-body").dataset.view==="questions"?rail?.rows:observedItems;
          const item=source?.find(m=>m.key===first.dataset.key);
          if(item && inspecting?.key!==item.key)inspectRow(item,false);
        }
      }
    });
  }
  function paint() {
    const rows=$("anchors"), scroll=rows.scrollTop, focused=rows.getRootNode().activeElement;
    const focusKey=rows.contains(focused)?focused.closest(".pe-wb-anchor")?.dataset.key:null;
    const focusMark=focused?.classList.contains("pe-bookmark");
    rows.replaceChildren();
    if(tab==="chat"&&!$("panel").hidden) {
      const primary=isCodexMap()?"questions":"messages";
      const view=mapView==="bookmarks"?"bookmarks":primary;
      const nativeQuestions=view==="questions" && !!rail;
      for(const button of shell.querySelectorAll("[data-map-view]")){
        button.hidden=button.dataset.mapView!=="bookmarks" && button.dataset.mapView!==primary;
        button.setAttribute("aria-pressed",String(view===button.dataset.mapView));
      }
      $("mark-count").textContent=String(marks.length);
      $("mark-empty").hidden=view!=="bookmarks" || marks.length>0;
      const known=new Map([...observedItems,...(rail?.rows||[])].map(m=>[m.key,m]));
      const savedItems=new Map(marks.map(m=>[m.messageId,m]));
      const all=view==="bookmarks"?marks.map(b=>known.get(b.messageId)||{key:b.messageId,text:b.caption}):
        nativeQuestions?rail.rows:view==="questions"?observedItems.filter(m=>m.role==="user"):observedItems;
      const layout=view==="questions" && !nativeQuestions?"local-questions":view;
      const ticks=view!=="bookmarks";
      $("map-body").toggleAttribute("data-ticks",ticks);
      tickNumbers=new Map(all.map((item,i)=>[item.key,item.ordinal??i+1]));
      const switched=$("map-body").dataset.view!==layout;
      if(switched){clearPreview();followReading=true;}
      rows.dataset.layout=$("map-body").dataset.view=layout;
      $("coverage").dataset.view=view;
      if(view==="questions" || (view==="messages" && all.length)){
        const total=doc.createElement("strong"),source=doc.createElement("span");
        const unit=view==="questions"?"条提问":all.some(item=>item.role==="turn")?"个位置":"条消息";
        total.textContent=all.length+" "+unit;
        source.textContent=view==="messages"?"当前已加载 "+loadedCount:nativeQuestions?"原生导航":"已读取";
        $("coverage").replaceChildren(total,source);
      }else $("coverage").textContent=view==="bookmarks"?(bookmarkTarget().chatId?"当前会话书签":"本页临时书签"):coverageText;
      $("coverage").title=view==="messages"?coverageText:"";
      for(const m of all){
        const row=doc.createElement("div");row.className="pe-wb-anchor";row.dataset.key=m.key;
        row.dataset.role=m.role||"bookmark";
        if(m.nativeCurrent)row.dataset.nativeCurrent="true";
        const go=doc.createElement("button");
        const savedMark=savedItems.get(m.key);
        const changed=savedMark && !m.ordinal && m.node && savedMark.caption!==m.text.slice(0,120);
        const state=!m.node?"待加载":changed?"待复核":"";
        const author=doc.createElement("small"), excerpt=doc.createElement("span");
        const assistantName=!mapRegion && current?.source==="codex"?"Codex":"ChatGPT";
        author.textContent=m.ordinal?(m.hasExcerpt?"提问 "+m.ordinal:"原生导航"):
          (m.role==="user"?"你":m.role==="assistant"?assistantName:m.role==="turn"?"对话回合":"书签");
        if(state)author.textContent+=" · "+state;
        excerpt.textContent=m.text.slice(0,150);
        go.type="button";go.onclick=()=>jump(m);
        if(ticks){
          row.dataset.compact="";row.toggleAttribute("data-unloaded",!m.node);
          const label=nativeQuestions?m.text:author.textContent+" "+m.text;
          go.setAttribute("aria-label",label);go.setAttribute("aria-description","序号 "+tickNumbers.get(m.key));
          excerpt.textContent=String(tickNumbers.get(m.key));go.append(excerpt);
        }else{
          go.append(author,excerpt);
        }
        go.setAttribute("aria-controls","pe-map-preview");
        go.onfocus=()=>{browsing=true;inspectRow(m);};
        go.onpointerenter=go.onpointermove=event=>{
          // Keyboard focus can scroll a long rail under a stationary mouse.
          if(lastPointer?.x===event.clientX && lastPointer.y===event.clientY)return;
          lastPointer={x:event.clientX,y:event.clientY};browsing=true;inspectRow(m);
        };
        row.append(go);
        if(!ticks){
          const star=doc.createElement("button");
          star.type="button";star.className="pe-bookmark";star.disabled=!markOwner;
          const saved=!!savedMark;
          star.setAttribute("aria-label",saved?"移除书签":"添加书签");star.setAttribute("aria-pressed",String(saved));
          star.title=star.getAttribute("aria-label")+(bookmarkTarget().chatId?"":"（仅此页）");
          star.onclick=()=>void bookmark(m,!saved);row.append(star);
        }
        rows.append(row);
      }
      const reading=view!=="bookmarks" && !nativeQuestions && readingLocation();
      const initial=all.find(m=>m.key===inspecting?.key) || all.find(m=>m.nativeCurrent || m.key===reading) || all[0];
      if(initial)inspectRow(initial,switched || browsing || !inspecting);else clearPreview();
      rows.scrollTop=scroll;
      if(focusKey){
        const replacement=[...rows.children].find(el=>el.dataset.key===focusKey);
        (focusMark?replacement?.lastElementChild:replacement?.firstElementChild)?.focus({preventScroll:true});
      }
    }
    highlight();
  }
  function scan(forcePaint=false) {
    if(signal.aborted)return;
    const previous=observedItems, previousRegion=mapRegion;
    let messages=current?.messages()||[];
    observedItems=current?.navigation?.(messages)||messages;
    const openMap=tab==="chat"&&!$("panel").hidden;
    if(openMap)tracking=true;
    let region=null, available=0;
    if(tracking && (chosenRegion || !observedItems.length)){
      const candidates=displayedChatRegions(doc,root.getRootNode().host);
      if(chosenRegion && !chosenRegion.node.isConnected && chosenRegion.owner && chosenRegion.url===doc.location.href){
        const replacements=candidates.filter(node=>node.getAttribute("data-chatgpt-conversation-selection-target")===chosenRegion.owner);
        if(replacements.length===1)chosenRegion.node=replacements[0];
      }
      if(chosenRegion && (chosenRegion.url!==doc.location.href ||
        chosenRegion.owner!==chosenRegion.node.getAttribute("data-chatgpt-conversation-selection-target")))chosenRegion=null;
      available=candidates.length;
      const hasConflict=current?.sessionId && !current.container;
      const auto=!hasConflict && candidates.length===1 && (!current?.sessionId || candidates[0]===current.container);
      region=chosenRegion?.node.isConnected ? chosenRegion.node : (auto ? candidates[0] : null);
    }
    const owner=region?.getAttribute("data-chatgpt-conversation-selection-target");
    if(region!==mapRegion || owner!==mapOwner){
      mapWatch?.disconnect();mapRegion=region;
      mapOwner=owner;
      if(region && region!==current?.container){
        mapWatch??=new win.MutationObserver(scheduleScan);
        observeMessages(mapWatch,region);
      }
    }
    if(mapRegion){
      messages=[];
      observedItems=mapLocations(mapRegion);
    }
    const regionKey=region ? (mapOwner ? "pane:"+mapOwner : region) :
      current?.container && (current.sessionId ? current.source+":"+current.sessionId : current.container);
    const visual=visualRows(observedItems);
    const area=region||current?.container;
    const frame=transcriptFrame(area,readingEditor(),visual);
    const collected=index.update(regionKey,visual,upwards,frame);
    loadedCount=collected.loaded;
    observedItems=collected.rows;
    const previousRail=rail;
    if(labelOwner!==regionKey){previewCache.clear();clearPreview();labelOwner=regionKey;}
    for(const row of observedItems){
      if(row.role!=="user" || !row.node)continue;
      const unit=row.node.closest("[data-content-search-unit-key]");
      if(unit)previewCache.set("rail:"+unit.getAttribute("data-content-search-unit-key"),row.text.slice(0,150));
    }
    if(chosenRail && !chosenRail.isConnected)chosenRail=null;
    rail=openMap && isCodexMap()?questionRail(doc,area,chosenRail):null;
    $("choose-rail").hidden=!openMap || !isCodexMap() || !!rail || !doc.querySelector("[data-thread-user-message-navigation-rail-list]");
    for(const row of rail?.rows||[]){
      if(row.hasExcerpt && rail.bound)previewCache.set(row.key,row.text);
      else if(rail.bound && previewCache.has(row.key)){row.text=previewCache.get(row.key);row.hasExcerpt=true;}
    }
    const railChanged=previousRail?.element!==rail?.element || previousRail?.rows.length!==rail?.rows.length ||
      rail?.rows.some((row,i)=>{const old=previousRail?.rows[i];return !old || old.key!==row.key || old.text!==row.text || old.nativeCurrent!==row.nativeCurrent;});
    const ownerChanged=bookmarkTarget().key!==markOwner;
    if(ownerChanged)void loadMarks();
    const unchanged=previousRegion===region && previous.length===observedItems.length &&
      previous.every((row,i)=>row.key===observedItems[i].key && row.node===observedItems[i].node && row.text===observedItems[i].text);
    for(let node=region||current?.container;node;node=node.parentElement){
      if(!scrollPositions.has(node))scrollPositions.set(node,node.scrollTop);
    }
    const mode=current?.source==="codex"?(current.sessionId?"Codex":"模式待确认"):"ChatGPT";
    const label=mapRegion?"当前聊天":mode;
    coverageText=observedItems.length
      ? label+" · 本次已发现 "+observedItems.length+" 个位置 · 当前已加载 "+collected.loaded
      : !current && !mapRegion?"尚未识别此页的聊天消息区。":label+" · "+(current?.container||mapRegion?"尚未读取到消息":"当前消息区尚未匹配");
    if(!observedItems.length && available>1)coverageText="有多个可见消息区，请点选正在阅读的聊天正文。";
    if(forcePaint || railChanged || ownerChanged || !unchanged || !observedItems.length)paint();
    $("diagnostics").hidden=!!observedItems.length;
    $("choose-region").hidden=!openMap || (!!observedItems.length && !mapRegion);
    if (!$("diagnostics").hidden && $("diagnostics").open) updateDiagnostics();
    $("count").closest("details").hidden = !messages.length;
    $("capture").hidden = !messages.length;
    captureButton.hidden = !messages.length;
    collection.refresh();
  }
  $("choose-region").onclick=()=>{
    close();choosing="region";
    notify("点一下要定位的聊天正文，Esc 取消。");
  };
  $("choose-rail").onclick=()=>{
    close();choosing="rail";notify("点左侧任一提问刻度，Esc 取消。");
  };
  doc.addEventListener("click",e=>{
    if(!choosing || e.composedPath().includes(root))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(choosing==="rail"){
      const list=e.target.closest?.("[data-thread-user-message-navigation-rail-list]");
      if(!list){notify("请点左侧的提问刻度。");return;}
      sync();chosenRail=list;mapView="questions";choosing=false;notify("");open("chat");return;
    }
    const node=regionAt(e.target);
    if(!node){notify("请点聊天正文中的一句话。");return;}
    choosing=false;sync();chosenRail=null;
    index.reset();
    chosenRegion={node,url:doc.location.href,owner:node.getAttribute("data-chatgpt-conversation-selection-target")};
    notify("");open("chat");
  },{capture:true,signal});
  doc.addEventListener("keydown",e=>{if(choosing && e.key==="Escape"){choosing=false;notify("");open("chat");}},listen);
  function updateDiagnostics() {
    const count=selector=>doc.querySelectorAll(selector).length;
    $("markers").textContent=[
      "ChatGPT 会话编号标记 "+count('[data-above-composer-conversation-id^="chatgpt:"]'),
      "ChatGPT 回合 "+count("[data-chatgpt-conversation-turn-id]"),
      "ChatGPT 消息区 "+count("[data-chatgpt-conversation-selection-target]"),
      "可见候选区 "+displayedChatRegions(doc,root.getRootNode().host).length,
      "消息角色标题 "+count("[data-conversation-role]"),
      "Codex 消息区标记 "+count("[data-response-annotation-conversation]"),
      "时间线 "+count("[data-app-action-timeline-scroll]"),
    ].join(" · ");
  }
  $("diagnostics").addEventListener("toggle",()=>{if($("diagnostics").open)updateDiagnostics();},listen);
  for(const btn of shell.querySelectorAll("[data-map-view]"))btn.addEventListener("click",()=>{
    mapView=btn.dataset.mapView;$("anchors").scrollTop=0;scan(true);
  },listen);
  let lastUrl, lastEditor;
  function observeMessages(observer,node) {
    observer.observe(node,{subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:["hidden","aria-hidden","class","style","data-message-id","data-chatgpt-selection-message-id","data-history-message-id","data-turn-key","data-conversation-role","data-response-annotation-target","data-chatgpt-conversation-selection-target"]});
  }
  function sameChat(a,b) {
    return a?.source===b?.source && a?.sessionId===b?.sessionId && a?.container===b?.container && a?.form===b?.form;
  }
  function sync(checkRegion=true) {
    void checkSource();
    const next=surface();
    const editor=editorFor(), url=doc.location.href;
    shell.hidden = !hasMap && !editor;
    $("manual").hidden = shell.hidden || Boolean(editor);
    if(lastUrl===url && lastEditor===editor && sameChat(next,current)){
      if(tracking && checkRegion && ((tab==="chat"&&!$("panel").hidden) || (mapRegion && (!mapRegion.isConnected || mapOwner!==mapRegion.getAttribute("data-chatgpt-conversation-selection-target"))) || (!mapRegion && !current?.container)))scheduleScan();
      return;
    }
    const keepIndex=lastUrl===url && !!next?.sessionId && next.sessionId===current?.sessionId && next.source===current?.source;
    const reopen=keepIndex && lastEditor===editor && next.form===current.form && !!next.container && !$("panel").hidden;
    lastUrl=url;lastEditor=editor;
    close(); forget(keepIndex); current=next;
    watch?.disconnect();scrollTarget?.removeEventListener("scroll",highlight,true);
    stopTimer();
    if(hasMap && current?.container){
      observed=current.container;
      watch=new win.MutationObserver(records=>{
        if(records.every(r=>current?.editor?.contains(r.target)))return;
        scheduleScan();
      });
      observeMessages(watch,observed);
      scrollTarget=doc;scrollTarget.addEventListener("scroll",highlight,{capture:true,signal});
    }
    if(hasMap){scan(true);void loadMarks();}
    if(reopen)open(tab);
    return true;
  }
  function meter() {
    const values=[...counts.values()];
    const total=values.reduce((n,value)=>n+value.tokens,0);
    const truncated=values.filter(value=>value.truncated).length;
    const budget=Number($("budget").value);
    $("meter").textContent="已读 "+counts.size+" 条 · "+(truncated?truncated+" 条已截断 · ":"")+"正文约 "+total.toLocaleString()+" Token（o200k_base）"+
      (budget>0?" · 自设预算剩余 "+Math.max(0,budget-total).toLocaleString():"")+" · 模型窗口余量未知";
  }
  $("count").onclick=async()=>{
    if(counting||!current)return;
    const s=current, gen=generation, epoch=++statsEpoch, items=s.messages();
    if(!items.length)return notify("当前没有可计量的正文。");
    counting=true;$("count").disabled=true;
    try {
      // Keep individual message boundaries and only publish a completed pass.
      const next=new Map(counts);
      for (let i=0;i<items.length;i+=12) {
        const batch=items.slice(i,i+12);
        const texts=batch.map(m=>m.text.slice(0,20000));
        const reply=await api.backend.invoke("countWorkbenchTokens",{texts});
        if(gen!==generation||epoch!==statsEpoch||signal.aborted)return;
        if(!reply.ok)return notify("计数暂不可用，或已加载的一组正文过长。");
        batch.forEach((m,j)=>next.set(m.key,{tokens:reply.counts[j],truncated:texts[j].length!==m.text.length}));
      }
      if(gen===generation){counts.clear();for(const [k,v] of next)counts.set(k,v);meter();}
    }catch {notify("无法统计正文。");}
    finally{if(gen===generation){counting=false;$("count").disabled=false;}}
  };
  $("budget").addEventListener("input",()=>{if(counts.size)meter();},listen);
  function header(label,count=null,child=false){
    childView=child;
    $("heading").textContent=label;$("total").textContent=count==null?"":String(count);
    $("back").hidden=tab==="home";$("pin").hidden=child||!Object.hasOwn(toolsByTab,tab);
    $("pin").setAttribute("aria-pressed",String(pinned===tab));
    $("pin").title=pinned===tab?"取消固定":"固定"+(toolsByTab[tab]||"")+"为快捷入口";
    $("pin").setAttribute("aria-label",$("pin").title);
  }
  function shortcut(){return shell.dataset.railStyle?pinned:"";}
  function refreshShortcut(){
    const direct=!shell.dataset.railStyle&&pinned;
    launcher.toggleAttribute("data-pinned",Boolean(direct));
    launcher.title=direct?toolsByTab[pinned]:"聊天工具";
    launcher.setAttribute("aria-label",launcher.title);
    const key=direct||"tools";
    if(launcher.dataset.icon!==key){
      launcher.dataset.icon=key;launcher.querySelector("svg").outerHTML=direct?toolIcon(pinned):railGlyph.tools;
    }
    $("run").hidden=!shortcut()&&!needsFallback;shortcutChanged?.();
  }
  $("pin").onclick=async()=>{
    const target=pinned===tab?"":tab;if(target&&!Object.hasOwn(toolsByTab,target))return;
    $("pin").disabled=true;
    try{
      const previous=await api.storage.get();await api.storage.set({...previous,workbenchShortcut:target||"none"});
    }catch{notify("固定入口保存失败，请重试。");}
    finally{$("pin").disabled=false;}
  };
  $("run").onclick=()=>{close();runFromMenu?.();};
  function setTab(next) {
    if(tab==="chat"&&next!=="chat")collection.reset();
    if(tab==="library"&&next!=="library")library.close();
    if(tab==="settings"&&next!=="settings")manual.stop();
    tab=next;
    header(toolsByTab[next]||"聊天工具");
    for(const pane of shell.querySelectorAll("[data-pane-wb]"))pane.hidden=pane.dataset.paneWb!==next;
    if(next==="library"){bindInsert();library.open(scope);}
    if(next==="chat" && hasMap){scan(true);void loadMarks();}
    if(next==="settings" && enhanceOptions)enhanceOptions.dispatchEvent(new win.Event("pe-options-open"));

  }
  function open(next="library",from=launcher) {
    sync();if(shell.hidden || (next==="chat"&&!hasMap))return;
    opener=from;
    followReading=true;
    $("panel").hidden=false;$("toggle").setAttribute("aria-expanded","true");
    if(next==="manual") {
      setTab("settings");
      $("manual").open=true;
      $("manual").querySelector("[data-input]").focus();
      return;
    }
    setTab(next);
    if(next!=="library")(next==="home"?shell.querySelector("[data-tab-wb]"):$("back")).focus({preventScroll:true});
  }
  function close(){
    library.close();
    clearPreview();
    manual.stop();
    choosing=false;
    $("panel").hidden=true;$("toggle").setAttribute("aria-expanded","false");
    collection.reset();insertion?.dispose();insertion=null;
  }
  function back(){
    if(tab==="library"&&library.back())return;
    if(tab!=="home"){const last=tab;setTab("home");shell.querySelector('[data-tab-wb="'+last+'"]')?.focus();return;}
    dismiss();
  }
  function dismiss(){close();(opener.isConnected?opener:launcher).focus({preventScroll:true});}
  $("toggle").onclick=()=>{if($("panel").hidden)open((!shell.dataset.railStyle&&pinned)||"home");else dismiss();};
  $("close").onclick=dismiss;$("back").onclick=back;
  doc.addEventListener("keydown",e=>{if(e.key==="Escape"&&!$("panel").hidden){e.preventDefault();back();}},listen);
  doc.addEventListener("pointerdown",e=>{
    if(!$("panel").hidden && tab!==pinned && !e.composedPath().includes(root) && !(tab==="chat"&&!$("capture").querySelector("[data-picking]").hidden))close();
  },{capture:true,signal});
  for(const b of shell.querySelectorAll("[data-tab-wb]"))b.onclick=()=>setTab(b.dataset.tabWb);
  $("undo").onclick=async()=>{
    const action=undo;if(!action)return;
    try {notify(await action.undo()?"已撤销插入。":"草稿已变化，请核对。");}
    finally{action.dispose();if(undo===action)undo=null;$("undo").hidden=true;}
  };
  function settings(value){
    pinned=Object.hasOwn(toolsByTab,value?.workbenchShortcut)?value.workbenchShortcut:"";
    refreshShortcut();
    header($("heading").textContent,$("total").textContent||null,childView);
    const name=String(value?.promptLibraryScope||"本机个人库").trim()||"本机个人库";
    if(name===scope)return;
    scope=name;localMarks=new WeakMap();forget();if(!$("panel").hidden)setTab(tab);else if(hasMap)void loadMarks();
  }
  let observedSettings=false;
  const off=api.storage.onChange(value=>{observedSettings=true;settings(value);});
  void api.storage.get().then(value=>{if(!signal.aborted&&!observedSettings)settings(value);}).catch(()=>{});
  signal.addEventListener("abort",()=>{
    watch?.disconnect();scrollTarget?.removeEventListener("scroll",highlight,true);clearTimeout(timer);clearTimeout(toast);
    if(renderFrame)win.cancelAnimationFrame(renderFrame);off?.();forget();shell.remove();
  },{once:true});
  const options=shell.querySelector("[data-rail-options]");
  options.replaceChildren(enhanceOptions);
  options.hidden=false;
  function placeLauncher(shape,toolbar){
    if(shape){
      shell.dataset.railStyle=shape;
      if(launcher.parentNode!==toolbar)toolbar.append(launcher);
    }else{
      delete shell.dataset.railStyle;
      if(launcher.parentNode!==shell)shell.prepend(launcher);
    }
    refreshShortcut();
  }
  sync();return {sync,open,close,placeLauncher,launcher,shortcut,notify,
    fallbackAccess(value){needsFallback=value;$("run").hidden=!value&&!shortcut();},
    resultActions(canUndo,canView){$("restore-result").hidden=!canUndo;$("show-result").hidden=!canView;},
    bindResults(restore,show){
      $("restore-result").onclick=()=>{close();void restore();};
      $("show-result").onclick=()=>{close();show();};
    },
    bindShortcut(render,enhance){shortcutChanged=render;runFromMenu=enhance;},
    useShortcut(from){if(!shortcut())return false;if(!$("panel").hidden&&tab===pinned)dismiss();else open(pinned,from);return true;}
  };
}
