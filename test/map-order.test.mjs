import assert from "node:assert/strict";
import { test } from "node:test";
import { createMapIndex } from "../widget/map-index.mjs";

function history() {
  const index=createMapIndex();
  const scroller={scrollTop:0,scrollHeight:0,clientHeight:300,ownerDocument:{},getBoundingClientRect:()=>({top:0})};
  function scan(labels,{height,top,up=false,end=false}){
    scroller.scrollHeight=height;scroller.scrollTop=top;
    const visible=labels.map((key,i)=>({key,text:key,role:"user",node:{getBoundingClientRect:()=>({top:20+i*30})}}));
    return index.update("chatgpt:history",visible,up,{scroller,atEnd:end,bottom:300}).rows.map(r=>r.key);
  }
  return scan;
}

test("loading disjoint older pages cannot put history after the confirmed latest reply",()=>{
  const scan=history(), tail=["q9","a9","q10","a10"];
  scan(tail,{height:1000,top:700,end:true});
  // Scroll anchoring increases scrollTop as older pages appear; the windows do not overlap.
  assert.deepEqual(scan(["q7","a7","q8","a8"],{height:2400,top:850}),["q7","a7","q8","a8",...tail]);
  const full=["q5","a5","q6","a6","q7","a7","q8","a8",...tail];
  assert.deepEqual(scan(["q5","a5","q6","a6"],{height:3100,top:720,up:true}),full);
  assert.deepEqual(scan(tail,{height:3100,top:2800,end:true}),full);
  assert.deepEqual(scan(["q10","a10","q11","a11"],{height:3300,top:3000,end:true}),[...full,"q11","a11"]);
});

test("returning to the end repairs an earlier guess even when every visible key is already known",()=>{
  const scan=history(), tail=["q9","a9","q10","a10"];
  scan(tail,{height:1300,top:750});
  scan(["q7","a7"],{height:2300,top:900});
  assert.deepEqual(scan(tail,{height:2300,top:2000,end:true}),["q7","a7",...tail]);
  // A completely new final window takes precedence over the old end and scroll direction.
  assert.deepEqual(scan(["q11","a11"],{height:2400,top:2100,end:true,up:true}),["q7","a7",...tail,"q11","a11"]);
});
