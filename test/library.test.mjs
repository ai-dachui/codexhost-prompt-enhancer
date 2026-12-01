import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { registerWorkbench } from "../backend/library.mjs";
import { tokenCounter } from "../backend/tokens.mjs";

test("prompt library is scoped, atomic, idempotent and preserves literal content", async t => {
  const dir=await mkdtemp(join(tmpdir(),"pe-library-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let scope="A";
  function start(){
    const methods=new Map();
    registerWorkbench({dataDir:dir,readSettings:async()=>({promptLibraryScope:scope})},(name,fn)=>methods.set(name,fn));
    return (name,params={})=>methods.get(name)(params);
  }
  let call=start();
  const item=(itemKey,body)=>({itemKey,body,origin:{kind:"manual"}});
  const input={scope,operationId:"batch",items:[item("a","  Alpha\r\n    执行 SQL {{draft}}\r\n"),item("c","第三项")]};
  const [a,b]=await Promise.all([call("savePromptEntries",input),call("savePromptEntries",input)]);
  assert.deepEqual(a.ids,b.ids);
  assert.equal(a.ids.length,2);
  call=start();
  assert.equal((await call("searchPromptEntries")).total,2);
  assert.equal((await call("getPromptEntry",{id:a.ids[0]})).entry.body,"  Alpha\n    执行 SQL {{draft}}\n");
  assert.equal((await call("searchPromptEntries",{query:"sql"})).rows[0].id,a.ids[0]);
  assert.equal((await call("savePromptEntries",{...input,items:[item("a","different")]})).error,"conflict");
  assert.equal((await call("savePromptEntries",{...input,operationId:"invalid",items:[item("a","ok"),item("b","  ")]})).ok,false);
  assert.equal((await call("searchPromptEntries")).total,2);
  scope="B";assert.equal((await call("searchPromptEntries")).total,0);
  assert.equal((await call("savePromptEntries",input)).error,"scopeChanged");
  scope="A";
  const base={source:"codex",chatId:"111"};
  await call("setMessageBookmark",{scope,...base,messageId:"m1",caption:"样例",saved:true});
  assert.equal((await call("getLocalWorkbench")).bookmarks.length,1);
  const [file]=await readdir(dir);
  await writeFile(join(dir,file),"{");
  await assert.rejects(call("savePromptEntries",input),/configError/);
  assert.equal(await readFile(join(dir,file),"utf8"),"{");
});

test("bundled tokenizer counts fixed Unicode strings with o200k_base",async t=>{
  const counter=tokenCounter();t.after(()=>counter.close());
  const result=await counter.count({texts:["Hello world","", "你好"]});
  assert.equal(result.encoding,"o200k_base");
  assert.deepEqual(result.counts,[2,0,1]);
});

test("edited and deleted entries retain immutable source, scoped receipts and untouched legacy folders",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"pe-150-library-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const methods=new Map(),scope="本机个人库";
  registerWorkbench({dataDir:dir,handle:(k,fn)=>methods.set(k,fn)},(k,fn)=>methods.set(k,fn));
  const call=(name,p)=>methods.get(name)(p||{});
  const input={scope,operationId:"create",items:[{itemKey:"0",body:"收藏的原句",origin:{kind:"chat",source:"codex",chatId:"a",messageId:"m1",role:"assistant",offset:6}}]};
  const id=(await call("savePromptEntries",input)).ids[0];
  const [path]=(await readdir(dir)).map(f=>join(dir,f));
  const old=JSON.parse(await readFile(path,"utf8"));
  old.folders=[{id:"old",name:"原目录",parent:null}];old.chats=[{source:"codex",chatId:"a",title:"旧聊天",folder:"old"}];
  await writeFile(path,JSON.stringify(old));
  const edit={scope,id,expectedRevision:0,title:"结论",body:"用证据支持 SQL",tags:["研究","研究"],pinned:true};
  const reply=await call("editPromptEntry",edit);
  assert.equal(reply.entry.quote,"收藏的原句");assert.deepEqual(reply.entry.tags,["研究"]);
  assert.deepEqual((await call("savePromptEntries",input)).ids,[id]);
  assert.equal((await call("editPromptEntry",{...edit,body:"过期覆盖"})).error,"conflict");
  assert.equal((await call("searchPromptEntries",{query:"研究 sql",tag:"研究"})).rows[0].id,id);
  assert.equal((await call("usePromptEntry",{scope,id})).ok,true);
  assert.equal((await call("deletePromptEntry",{scope,id,expectedRevision:1})).ok,true);
  assert.deepEqual((await call("savePromptEntries",input)).ids,[id]);
  assert.equal((await call("searchPromptEntries")).total,0);
  const saved=JSON.parse(await readFile(path,"utf8"));
  assert.deepEqual(saved.chats,old.chats);assert.deepEqual(saved.folders,old.folders);
  for(const name of ["trackLocalChat","createLocalFolder","moveLocalChats"])assert.equal(methods.has(name),false);
});
