import { revealPromptSource } from "./source-navigation.mjs";

const errors = {
  configError:"提示词库文件无法读取，原文件已保留。", scopeChanged:"本机库范围已变化，请重新打开。",
  invalidEntries:"请检查名称、标签与正文。正文最多 65,536 个字符，每条最多 32 个标签。",
  libraryFull:"本机库容量不足。", conflict:"另一窗口已更改此条目。当前编辑内容已保留。", missing:"这条提示词已被删除。",
};
export function libraryError(reply){return errors[reply?.error]||"操作失败，请重试。";}

export function mountPromptLibrary(parent,api,signal,insertion) {
  const doc=parent.ownerDocument, manager=!insertion;
  const section=doc.createElement("section");
  section.className="pe-library"+(manager?" pe-lib-manager":" pe-lib-picker");
  section.innerHTML='<header class="pe-section-heading"><h3>提示词库</h3><button type="button" data-add>手动添加</button></header>'+
    '<form hidden data-form><label>名称（可选）<input data-title maxlength="240"></label><label>提示词正文<textarea data-body rows="4" maxlength="65536"></textarea></label><div class="pe-actions"><button class="pe-primary" type="submit">保存</button><button type="button" data-cancel>取消</button></div></form>'+
    '<div class="pe-lib-layout"><div class="pe-lib-catalog"><label><span class="pe-visually-hidden">搜索名称、正文或标签</span><input data-query type="search" aria-label="搜索提示词" placeholder="搜索名称、正文或标签" maxlength="1000"></label><div data-filters class="pe-actions"></div><small data-count></small><div class="pe-library-list" data-rows></div><button type="button" data-more hidden>更多结果</button></div>'+
    '<article hidden data-preview><div data-actions class="pe-actions"><small data-save-status></small><button type="button" data-pin>置顶</button><button type="button" data-copy>复制正文</button><button type="button" data-delete>删除</button></div>'+
    '<div data-confirm hidden>删除这条提示词？ <button type="button" data-yes>确认删除</button> <button type="button" data-no>取消</button></div>'+
    '<strong data-name></strong><pre data-full></pre><label data-edit-name>名称<input data-edit-title maxlength="240"></label><label data-edit-label>标签<input data-tags placeholder="用逗号分隔" maxlength="2080"></label><label data-edit-text>可复用正文<textarea data-edit-body rows="7" maxlength="65536"></textarea></label>'+
    '<section data-source hidden><div class="pe-section-heading"><strong>收藏时的原文</strong><button type="button" data-reveal>跳回原文</button></div><small data-origin></small><pre data-quote></pre><button type="button" data-copy-quote>复制原句</button></section>'+
    '<button type="button" data-insert hidden class="pe-primary"></button><button data-reload type="button" hidden>重新载入已保存版本</button></article></div><p role="status" data-status></p>';
  parent.append(section);
  const $=key=>section.querySelector("[data-"+key+"]");
  const on=(el,type,fn)=>el.addEventListener(type,fn,{signal});
  const invoke=(method,params)=>api.backend.invoke(method,params);
  const status=msg=>{$("status").textContent=msg;};
  for(const k of ["edit-name","edit-label","edit-text","delete","pin","save-status"])$(k).hidden=!manager;
  for(const k of ["name","full"])$(k).hidden=manager;
  let selected, scope, cursor, tag="", active, querySeq=0, detailSeq=0, changes=0;
  let dirty=false, conflict=false, saving=null, searchTimer,saveTimer,pendingCreate,creating=false,delivering=false;
  function stateText(s){$("save-status").textContent=s;}
  function recoveryKey(){return "pe.library.draft."+JSON.stringify([scope,selected?.id]);}
  function fields(){return {title:$("edit-title").value,body:$("edit-body").value,
    tags:$("tags").value.split(/[,，]/u).map(t=>t.trim()).filter(Boolean),pinned:$("pin").getAttribute("aria-pressed")==="true"};}
  function pin(on){$("pin").setAttribute("aria-pressed",String(on));$("pin").textContent=on?"取消置顶":"置顶";}
  function fill(f){$("edit-title").value=f.title;$("edit-body").value=f.body;$("tags").value=f.tags.join("，");pin(f.pinned);}
  function recovery(value){try{const store=doc.defaultView.sessionStorage;if(value)store.setItem(recoveryKey(),JSON.stringify(value));else store.removeItem(recoveryKey());}catch{}}
  function resetDetail(){++detailSeq;selected=null;active=null;dirty=conflict=false;clearTimeout(saveTimer);$("preview").hidden=true;$("confirm").hidden=$("reload").hidden=true;}
  function selectRow(id){active=id;for(const row of $("rows").querySelectorAll("[data-entry]"))row.setAttribute("aria-pressed",String(row.dataset.entry===id));}
  function labelInsert(){const label=insertion?.label();$("insert").hidden=!label;$("insert").textContent=label||"";}
  async function flush(){
    clearTimeout(saveTimer);
    if(saving){const ok=await saving;return ok && (!dirty||flush());}
    if(!dirty)return true;
    if(conflict||!selected||signal.aborted)return false;
    const item=selected, version=changes, data=fields(), currentScope=scope;
    stateText("正在保存…");
    const request=(async()=>{
      try{
        const r=await invoke("editPromptEntry",{scope:currentScope,id:item.id,expectedRevision:item.revision,...data});
        if(signal.aborted||selected!==item||scope!==currentScope)return false;
        if(!r.ok){
          conflict=["missing","conflict"].includes(r.error);$("reload").hidden=!conflict;
          stateText("尚未保存");status(libraryError(r));return false;
        }
        Object.assign(item,r.entry);
        if(version===changes){dirty=false;recovery(null);stateText("已自动保存");}
        else recovery({revision:item.revision,...fields()});
        return true;
      }catch{if(selected===item){stateText("尚未保存");status("写入未确认，可在此页继续编辑。");}return false;}
    })();
    saving=request;
    const ok=await request;
    if(saving===request)saving=null;
    if(!ok)return false;
    if(dirty)return flush();
    void list(false,false);return true;
  }
  function edited(){
    if(!selected)return;
    changes++;dirty=true;stateText("待保存");recovery({revision:selected.revision,...fields()});
    clearTimeout(saveTimer);if(!conflict)saveTimer=setTimeout(flush,440);
  }
  async function show(id,discard=false){
    if(!id)return false;
    if(!discard && selected?.id===id){selectRow(id);labelInsert();return true;}
    if(!discard && !(await flush()))return false;
    const ticket=++detailSeq, s=scope;selectRow(id);
    try{
      const r=await invoke("getPromptEntry",{id,scope:s});
      if(signal.aborted||ticket!==detailSeq||s!==scope)return false;
      if(!r.ok){status(libraryError(r));return false;}
      if(!discard && dirty){
        if(!await flush()){selectRow(selected?.id);return false;}
        if(signal.aborted||ticket!==detailSeq||s!==scope)return false;
      }
      selected=r.entry;dirty=conflict=false;$("confirm").hidden=$("reload").hidden=true;
      $("preview").hidden=false;$("name").textContent=selected.title;$("full").textContent=selected.body;labelInsert();
      const origin=selected.origin;$("source").hidden=origin.kind!=="chat";
      $("origin").textContent=origin.kind==="chat"?[origin.source==="codex"?"Codex":origin.source==="chatgpt"?"ChatGPT":"CodexHost Web",
        origin.role==="user"?"你的消息":"助手回复","会话 "+origin.chatId.slice(-8)].join(" · "):"";
      $("origin").title=origin.chatId||"";
      $("quote").textContent=selected.quote||"";
      if(manager){
        fill(selected);stateText("已保存");
        let draft;try{draft=JSON.parse(doc.defaultView.sessionStorage.getItem(recoveryKey()));}catch{}
        if(draft&&!discard&&typeof draft.body==="string"&&Array.isArray(draft.tags)){
          fill(draft);dirty=true;changes++;
          conflict=draft.revision!==selected.revision;$("reload").hidden=!conflict;
          if(conflict){status("已恢复本页草稿，服务器版本已变化。");stateText("待核对");}
          else {stateText("已恢复草稿");saveTimer=setTimeout(flush,440);}
        }
      }
      return true;
    }catch{if(ticket===detailSeq)status("无法读取正文。");return false;}
  }
  async function list(more=false,auto=true){
    clearTimeout(searchTimer);
    if(auto && !(await flush()))return;
    const ticket=++querySeq;
    const query=$("query").value;
    $("more").hidden=true;
    try{
      const r=await invoke("searchPromptEntries",{query,tag,...(more?{scope,cursor}:{})});
      if(signal.aborted||ticket!==querySeq)return;
      if(!r.ok){if(more&&r.error==="conflict")return list(false,auto);status(libraryError(r));return;}
      scope=r.scope;cursor=r.next;$("count").textContent=scope+" · "+r.total+" 条";
      if(!more){
        $("rows").replaceChildren();$("filters").replaceChildren();
        if(manager && (r.tags.length||tag))for(const t of ["",...new Set([...r.tags,...(tag?[tag]:[])])]){
          const b=doc.createElement("button");b.type="button";b.textContent=t||"全部";b.dataset.tag=t;
          b.setAttribute("aria-pressed",String(tag===t));$("filters").append(b);
        }
      }
      for(const item of r.rows){
        const b=doc.createElement("button");b.type="button";b.dataset.entry=item.id;
        const title=doc.createElement("strong"), snippet=doc.createElement("small");
        title.textContent=(item.pinned?"★ ":"")+item.title;snippet.textContent=item.snippet;
        b.append(title,snippet);if(item.tags.length){const tags=doc.createElement("small");tags.textContent=item.tags.join(" · ");b.append(tags);}
        $("rows").append(b);
      }
      const rows=[...$("rows").querySelectorAll("[data-entry]")],keep=rows.find(b=>b.dataset.entry===active);
      $("more").hidden=!cursor;
      if(!rows.length){$("rows").textContent=query||tag?"没有匹配的提示词。":"还没有提示词。";if(auto&&!dirty)resetDetail();return;}
      if(auto && !more)await show(keep?.dataset.entry||rows[0].dataset.entry);
      else selectRow(active);
    }catch{if(!signal.aborted&&ticket===querySeq)status("无法加载提示词库。");}
  }
  async function deliver(copy){
    if(delivering||!selected||active!==selected.id)return;
    const item=selected,s=scope;delivering=true;
    try{
      if(!(await flush())||item!==selected||s!==scope)return;
      if(copy){await doc.defaultView.navigator.clipboard.writeText(item.body);status("已复制。");}
      else{
        const result=await insertion?.apply(item.body);
        if(!result?.ok){status(result?.message||"目标不可写，请复制正文。");return;}
        status(result.message);labelInsert();
      }
      await invoke("usePromptEntry",{scope:s,id:item.id}).catch(()=>{});
    }catch{status("操作未确认，可选择正文手动复制。");}finally{delivering=false;}
  }
  on($("rows"),"click",e=>{const b=e.target.closest("[data-entry]");if(b)void show(b.dataset.entry);});
  on($("filters"),"click",async e=>{const b=e.target.closest("[data-tag]");if(b && await flush()){tag=b.dataset.tag;void list();}});
  on($("query"),"input",()=>{++querySeq;++detailSeq;clearTimeout(searchTimer);
    if(!manager){resetDetail();$("rows").replaceChildren();}searchTimer=setTimeout(list,100);});
  on($("query"),"keydown",async e=>{
    if(!insertion || e.isComposing || e.keyCode===229)return;
    const rows=[...$("rows").querySelectorAll("[data-entry]")],i=rows.findIndex(b=>b.dataset.entry===active);
    if(!rows.length)return;
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){
      e.preventDefault();const b=rows[(i+(e.key==="ArrowDown"?1:-1)+rows.length)%rows.length];
      b.scrollIntoView({block:"nearest"});await show(b.dataset.entry);
    }else if(e.key==="Enter"){
      e.preventDefault();if(await show(active||rows[0].dataset.entry))await deliver(e.ctrlKey||e.metaKey||!insertion.label());
    }
  });
  on($("more"),"click",()=>void list(true));
  on($("add"),"click",async()=>{if(await flush()){$("form").hidden=false;$("body").focus();}});
  on($("cancel"),"click",()=>{$("form").hidden=true;});
  on($("form"),"input",()=>{pendingCreate=null;});
  on($("form"),"submit",async e=>{
    e.preventDefault();if(creating)return;
    if(!scope||!$("body").value.trim())return status("请等词库加载并填写正文。");
    const s=scope;pendingCreate??={operationId:crypto.randomUUID(),scope:s,items:[{itemKey:"manual",title:$("title").value,body:$("body").value,origin:{kind:"manual"}}]};
    creating=true;for(const el of $("form").elements)el.disabled=true;
    try{
      const r=await invoke("savePromptEntries",pendingCreate);
      if(signal.aborted||scope!==s)return;if(!r.ok)return status(libraryError(r));
      pendingCreate=null;$("form").reset();$("form").hidden=true;tag=$("query").value="";active=r.ids[0];
      await list();status("已存入提示词库。");
    }catch{status("保存未确认，可以重试。");}finally{creating=false;for(const el of $("form").elements)el.disabled=false;}
  });
  for(const k of ["edit-title","edit-body","tags"])on($(k),"input",edited);
  on($("pin"),"click",()=>{pin($("pin").getAttribute("aria-pressed")!=="true");edited();void flush();});
  on($("reload"),"click",()=>{if(selected){recovery(null);dirty=conflict=false;void show(selected.id,true);}});
  on($("delete"),"click",()=>{$("confirm").hidden=false;});on($("no"),"click",()=>{$("confirm").hidden=true;});
  on($("yes"),"click",async()=>{
    if(!selected||!(await flush()))return;const item=selected,s=scope;
    try{const r=await invoke("deletePromptEntry",{id:item.id,scope:s,expectedRevision:item.revision});
      if(item!==selected||scope!==s||signal.aborted)return;
      if(!r.ok)return status(libraryError(r));recovery(null);resetDetail();await list();status("已删除。");
    }catch{status("删除未确认，请重开核对。");}
  });
  on($("copy"),"click",()=>void deliver(true));on($("insert"),"click",()=>void deliver(false));
  on($("copy-quote"),"click",async()=>{try{await doc.defaultView.navigator.clipboard.writeText(selected.quote);status("已复制原句。");}catch{status("请划选原句复制。");}});
  on($("reveal"),"click",async()=>{
    if(!selected || !await flush())return;
    try{status(await revealPromptSource(doc,selected,scope,api.hostTarget));}
    catch{status("未能打开来源。可复制原句，在来源聊天中查找。");}
  });
  const off=api.storage.onChange(settings=>{
    const next=String(settings.promptLibraryScope||"本机个人库").trim()||"本机个人库";
    if(scope!==undefined && next!==scope){++querySeq;resetDetail();scope=undefined;pendingCreate=null;tag=$("query").value="";
      $("form").reset();$("form").hidden=true;status("");void list();}
  });
  signal.addEventListener("abort",()=>{clearTimeout(saveTimer);clearTimeout(searchTimer);off?.();},{once:true});
  return {open(){status("");if(insertion)$("query").focus({preventScroll:true});return list();}};
}
