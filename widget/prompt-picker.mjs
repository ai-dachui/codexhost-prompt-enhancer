import { libraryError } from "../shared/prompt-library-ui.mjs";
import { revealPromptSource } from "../shared/source-navigation.mjs";
import { toolIcon } from "../shared/rail.mjs";

// The chat picker is a list OR a reader. The standalone library owns editing.
export function mountPromptPicker(parent,api,signal,actions){
  const doc=parent.ownerDocument, root=doc.createElement("section");
  root.className="pe-library pe-chat-picker";
  root.innerHTML=`
    <div data-list>
      <div class="pe-picker-search"><input type="search" data-query aria-label="搜索提示词" placeholder="搜索名称、正文或标签" maxlength="1000">
        <button type="button" data-add aria-expanded="false">＋ 添加</button>
        <div data-add-menu hidden><button type="button" data-capture>从当前对话添加</button><button type="button" data-new>手动新建</button></div>
      </div>
      <div data-rows class="pe-picker-rows"></div>
      <button type="button" data-more hidden>更多结果</button>
    </div>
    <article data-preview hidden>
      <header><strong data-name></strong><button type="button" data-copy title="复制正文" aria-label="复制正文">${toolIcon("copy")}</button></header>
      <div class="pe-picker-reading" tabindex="0" aria-label="提示词正文"><div data-full></div>
        <details data-source><summary>收藏时的原句</summary><small data-origin></small><div data-quote></div><button type="button" data-copy-quote>复制原句</button></details></div>
      <footer><button type="button" data-reveal>跳回原文 ↗</button><button type="button" data-insert class="pe-primary"></button></footer>
    </article>
    <form data-form hidden><label>名称（可选）<input data-title maxlength="240"></label><label>正文<textarea data-body required maxlength="65536" rows="4"></textarea></label><button class="pe-primary" type="submit">保存提示词</button></form>
    <small role="status" data-status></small>`;
  parent.append(root);
  const $=k=>root.querySelector("[data-"+k+"]");
  const on=(el,type,fn)=>el.addEventListener(type,fn,{signal});
  const rpc=(method,params)=>api.backend.invoke(method,params);
  let screen="list",scope="",cursor,chosen,active,total=0,queries=0,reads=0,timer,submitting=false,delivering=false,createOp;
  function status(text){$("status").textContent=text;}
  function menu(open){$("add-menu").hidden=!open;$("add").setAttribute("aria-expanded",String(open));}
  function view(next){
    screen=next;menu(false);status("");
    for(const k of ["list","preview","form"])$(k).hidden=k!==next;
    actions.header(next==="form"?"添加提示词":next==="preview"?"提示词详情":"提示词库",next==="list"?total:null,next!=="list");
  }
  function select(id){
    active=id;
    for(const b of $("rows").querySelectorAll("[data-entry]"))b.toggleAttribute("data-current",b.dataset.entry===id);
  }
  function button(label,icon,key){
    const b=doc.createElement("button");b.type="button";b.dataset[key]="";b.title=b.ariaLabel=label;b.innerHTML=toolIcon(icon);return b;
  }
  function row(item){
    const line=doc.createElement("div"),main=doc.createElement("button"),name=doc.createElement("strong"),snippet=doc.createElement("small");
    line.className="pe-picker-row";line.dataset.row=item.id;main.type="button";main.dataset.entry=item.id;
    name.textContent=(item.pinned?"★ ":"")+item.title;
    const excerpt=item.snippet.trim();snippet.textContent=excerpt!==item.title?excerpt:item.tags.join(" · ");
    main.append(name,snippet);line.append(main,button("复制正文","copy","rowCopy"));
    const label=actions.label();if(label)line.append(button(label,"insert","rowInsert"));
    return line;
  }
  async function search(more=false){
    clearTimeout(timer);const ticket=++queries;
    $("more").disabled=true;
    try{
      const r=await rpc("searchPromptEntries",{query:$("query").value,...(more?{cursor,scope}:{})});
      if(signal.aborted||ticket!==queries)return;
      if(!r.ok){if(more&&r.error==="conflict")return search();status(libraryError(r));return;}
      scope=r.scope;total=r.total;cursor=r.next;
      if(!more)$("rows").replaceChildren();
      $("rows").append(...r.rows.map(row));
      if(!total)$("rows").textContent=$("query").value?"没有匹配的提示词。":"还没有提示词。";
      $("more").hidden=!cursor;
      if(screen==="list")actions.header("提示词库",total,false);
    }catch{if(ticket===queries)status("无法加载提示词库。");}
    finally{if(ticket===queries)$("more").disabled=false;}
  }
  async function load(id){
    const ticket=++reads,s=scope;
    const r=await rpc("getPromptEntry",{id,scope:s});
    if(signal.aborted||ticket!==reads||s!==scope)return;
    if(!r.ok){status(libraryError(r));return;}
    return r.entry;
  }
  async function present(id){
    select(id);
    try{
      const item=await load(id);if(!item)return;
      chosen=item;view("preview");$("name").textContent=item.title;$("full").textContent=item.body;
      const from=item.origin,chat=from.kind==="chat";$("source").open=false;$("source").hidden=$("reveal").hidden=!chat;
      $("origin").textContent=chat?[from.source==="codex"?"Codex":from.source==="chatgpt"?"ChatGPT":"Web",from.role==="user"?"你的消息":"助手回复","会话 "+from.chatId.slice(-8)].join(" · "):"";
      $("quote").textContent=item.quote||"";const label=actions.label();$("insert").hidden=!label;$("insert").textContent=label||"";
      const reader=root.querySelector(".pe-picker-reading");reader.scrollTop=0;reader.focus({preventScroll:true});
    }catch{status("无法读取正文。");}
  }
  async function deliver(id,copy){
    if(delivering)return;delivering=true;
    try{
      const s=scope,item=chosen?.id===id?chosen:await load(id);if(!item||s!==scope||signal.aborted)return;
      if(copy){await doc.defaultView.navigator.clipboard.writeText(item.body);status("已复制正文。");}
      else{
        const r=await actions.apply(item.body);if(signal.aborted)return;
        status(r.message);if(!r.ok)return;
        $("insert").hidden=!actions.label();
        if(!actions.label())for(const b of $("rows").querySelectorAll("[data-row-insert]"))b.hidden=true;
      }
      await rpc("usePromptEntry",{scope:s,id}).catch(()=>{});
    }catch{status(copy?"复制失败，可在详情中选择正文复制。":"未能确认插入，请核对草稿。");}
    finally{delivering=false;}
  }
  function back(){
    if(!$("add-menu").hidden){menu(false);$("add").focus();return true;}
    if(screen==="list")return false;
    ++reads;chosen=null;view("list");($("rows").querySelector("[data-current]")||$("query")).focus({preventScroll:true});return true;
  }
  function close(){clearTimeout(timer);++reads;++queries;chosen=null;screen="closed";menu(false);}
  on($("rows"),"click",e=>{
    const line=e.target.closest("[data-row]");if(!line)return;
    const b=e.target.closest("button");if(!b)return;const id=line.dataset.row;
    if(b.hasAttribute("data-entry"))void present(id);else void deliver(id,b.hasAttribute("data-row-copy"));
  });
  on($("query"),"input",()=>{
    ++queries;++reads;cursor=null;active=null;$("rows").replaceChildren();$("more").hidden=true;clearTimeout(timer);timer=setTimeout(search,100);
  });
  on($("query"),"keydown",e=>{
    if(e.isComposing||e.keyCode===229)return;
    const rows=[...$("rows").querySelectorAll("[data-entry]")],i=rows.findIndex(b=>b.dataset.entry===active);
    if(!rows.length)return;
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){
      e.preventDefault();const b=rows[i<0?(e.key==="ArrowDown"?0:rows.length-1):(i+(e.key==="ArrowDown"?1:-1)+rows.length)%rows.length];
      select(b.dataset.entry);b.scrollIntoView({block:"nearest"});
    }else if(e.key==="Enter"){
      e.preventDefault();void deliver(rows[Math.max(0,i)].dataset.entry,e.ctrlKey||e.metaKey||!actions.label());
    }
  });
  on($("add"),"click",()=>menu($("add-menu").hidden));
  on(doc,"pointerdown",e=>{if(!$("add-menu").hidden&&!e.composedPath().includes($("add-menu"))&&!e.composedPath().includes($("add")))menu(false);});
  on($("new"),"click",()=>{view("form");$("body").focus();});
  on($("form"),"input",()=>{createOp=null;});
  on($("form"),"submit",async e=>{
    e.preventDefault();if(submitting||!scope||!$("body").value.trim())return;
    const s=scope;createOp??=crypto.randomUUID();submitting=true;
    for(const el of $("form").elements)el.disabled=true;
    try{
      const r=await rpc("savePromptEntries",{scope:s,operationId:createOp,items:[{itemKey:"manual",body:$("body").value,title:$("title").value,origin:{kind:"manual"}}]});
      if(signal.aborted||s!==scope)return;if(!r.ok){status(libraryError(r));return;}
      $("form").reset();createOp=null;if(screen!=="form")return;
      $("query").value="";view("list");await search();status("已存入提示词库。");$("query").focus();
    }catch{status("保存未确认，可重试。");}
    finally{submitting=false;for(const el of $("form").elements)el.disabled=false;}
  });
  on($("more"),"click",()=>void search(true));
  on($("capture"),"click",()=>{menu(false);actions.collect();});
  on($("copy"),"click",()=>chosen&&deliver(chosen.id,true));on($("insert"),"click",()=>chosen&&deliver(chosen.id,false));
  on($("reveal"),"click",async()=>{
    if(!chosen)return;try{status(await revealPromptSource(doc,chosen,scope,api.hostTarget));}catch{status("请在来源会话中核对原句。");}
  });
  on($("copy-quote"),"click",async()=>{try{await doc.defaultView.navigator.clipboard.writeText(chosen.quote);status("已复制原句。");}catch{status("请划选原句复制。");}});
  signal.addEventListener("abort",close,{once:true});
  return {captureButton:$("capture"),back,close,open(nextScope){
    close();if(nextScope!==scope){$("form").reset();$("query").value="";createOp=null;total=0;}
    scope=nextScope;active=null;$("rows").replaceChildren();$("more").hidden=true;
    view("list");$("query").focus({preventScroll:true});void search();
  }};
}
