import { railStyle } from "./rail.mjs";
import { hasVisibleRequest } from "./draft.mjs";

const STORAGE = "codexhost-prompt-enhancer.widget-position.v1";
const RAIL_Y = "codexhost-prompt-enhancer.rail-y.v1";
const INSET = 16;
const SNAP = 44;

export function installDock(widget, button, signal, hostTarget, getEditor, storage, placeRail, fallbackAccess) {
  const view = widget.ownerDocument.defaultView;
  const toolbar = button.closest(".pe-toolbar") ?? button;
  let frame = 0;
  let needsFallback=false;
  function pending(value){
    if(value===needsFallback)return;
    needsFallback=value;widget.toggleAttribute("data-inline-pending",value);fallbackAccess?.(value);
  }
  const composerSelector = "[data-codex-composer-root], form[data-chatgpt-composer]";
  let placement="auto", slot, failed, shape, railY=0.5;
  let drag, suppressClick=false;
  try{
    const savedY=view.localStorage.getItem(RAIL_Y);
    if(savedY!==null && Number.isFinite(Number(savedY)))railY=Math.max(0,Math.min(1,Number(savedY)));
  }catch{}
  function release(){
    if(slot){view.dispatchEvent(new view.CustomEvent("cx-personal-prompt:dock",{detail:{release:true}}));slot=undefined;}
  }
  function setPlacement(s){
    placement=["inline","floating"].includes(s?.composerPlacement)?s.composerPlacement:"auto";
    const nextShape=hostTarget==="desktop" && placement==="floating"?railStyle(s):undefined;
    if(shape!==nextShape){
      shape=nextShape;
      if(drag){suppressClick=drag.moved;drag=undefined;delete widget.dataset.dragging;}
      if(shape)widget.dataset.railStyle=shape;else delete widget.dataset.railStyle;
      placeRail?.(shape);
    }
    failed=null;schedule();
  }
  let received=false;
  const stopStorage=storage?.onChange(s=>{received=true;setPlacement(s);});
  void storage?.get().then(s=>{if(!received&&!signal.aborted)setPlacement(s);}).catch(()=>{});
  view.addEventListener("cx-personal-prompt:dock-ready",()=>{failed=null;schedule();},{signal});
  let composer;
  let editor;
  const mutation = new view.MutationObserver(records=>{
    if(records.some(r=>r.type==="attributes"?r.target!==slot:
      [...r.addedNodes,...r.removedNodes].some(n=>n!==slot&&!n.hasAttribute?.("data-pe-submit-space"))))failed=null;
    schedule();
  });
  const resize = new view.ResizeObserver(schedule);
  let position;
  let touchExpanded = false;
  try {
    const saved = JSON.parse(view.localStorage.getItem(STORAGE) || "null");
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) &&
        [null, "left", "right"].includes(saved.edge)) position = saved;
  } catch { /* The widget still works when storage is unavailable. */ }

  function align() {
    if(!composer || composer.closest("[inert],[hidden],[data-codex-composer-request]") ||
       hasVisibleRequest(composer))return false;
    const tails=[...composer.querySelectorAll("[data-composer-trailing-controls]")].filter(el=>
      el.closest(composerSelector)===composer && el.getClientRects().length && !el.closest('[hidden],[inert],[aria-hidden=true]'));
    const tail=tails.length===1?tails[0]:composer;
    const buttons=[...tail.querySelectorAll("button")].filter(b=>b.closest(composerSelector)===composer &&
      !b.closest("[hidden],[inert],[aria-hidden=true]") && b.getClientRects().length &&
      view.getComputedStyle(b).visibility!=="hidden");
    const actions=buttons.filter(b=>{
      const label=(b.getAttribute("aria-label")||b.title||b.textContent||"").trim();
      const primaryLabel=/^(?:send|submit|steer|queue|resume)(?:$|[ (·])|^stop(?:$| (?:generating|response)|\s*[（(])|^(?:发送|提交|停止|排队|引导|继续|恢复|加入队列)(?:$|消息|生成|回答|任务|[ （(])/i;
      return primaryLabel.test(label) ||
        (composer.matches("form[data-chatgpt-composer]") && b.getAttribute("type")==="submit") ||
        ["send-button","stop-button"].includes(b.getAttribute("data-testid"));
    });
    if(!actions.length && tails.length===1){
      actions.push(...buttons.filter(b=>b.matches(".size-token-button-composer.bg-composer-primary:not([data-composer-voice-start])")));
    }
    if(actions.length!==1)return false;
    const action=actions[0];
    let anchor=action,parent=action.parentElement;
    while(parent && composer.contains(parent)){
      const style=view.getComputedStyle(parent);
      if(style.display.includes("flex") && style.flexDirection==="row" &&
        (parent===tail || [...parent.children].some(n=>n!==anchor&&!n.hasAttribute("data-pe-submit-space")&&n.getClientRects().length)))break;
      anchor=parent;parent=parent.parentElement;
    }
    if(!parent || !composer.contains(parent))return false;
    const width=toolbar.offsetWidth,height=toolbar.offsetHeight,bounds=composer.getBoundingClientRect();
    if(!width||!height||bounds.width<width+100)return false;
    const signature=[bounds.width,width,height,...buttons.map(b=>Math.round(b.getBoundingClientRect().width))].join("/");
    if(failed?.anchor===anchor && failed.signature===signature)return false;
    const detail={composer,anchor,width,height};
    view.dispatchEvent(new view.CustomEvent("cx-personal-prompt:dock",{detail}));
    if(!detail.slot?.isConnected)return false;
    slot=detail.slot;
    const box=slot.getBoundingClientRect(),send=action.getBoundingClientRect();
    const overlaps=buttons.some(b=>{const r=b.getBoundingClientRect();return r.left<box.right-1 && r.right>box.left+1 && r.top<box.bottom-1 && r.bottom>box.top+1;});
    if(box.width<width-1 || box.left<Math.max(bounds.left,0) || send.right>Math.min(bounds.right,view.innerWidth)+1 ||
       box.right>send.left+1 || send.left-box.right>18 || box.top>=send.bottom || box.bottom<=send.top || overlaps){
      failed={anchor,signature};return false;
    }
    widget.dataset.aligned="";
    widget.style.setProperty("--pe-dock-x",(box.left+box.width/2)+"px");
    widget.style.setProperty("--pe-dock-y",(box.top+box.height/2)+"px");
    widget.dataset.panelSide="left";widget.toggleAttribute("data-panel-below",box.top<view.innerHeight*0.4);
    return true;
  }

  function fitPanel() {
    const bounds = toolbar.getBoundingClientRect();
    const width = view.innerWidth;
    const font = parseFloat(view.getComputedStyle(widget.ownerDocument.documentElement).fontSize);
    const panelWidth = Math.min(22 * font, width - 16);
    const origin = widget.dataset.panelSide === "right" ? bounds.left : bounds.right - panelWidth;
    const left = Math.max(8, Math.min(origin, width - panelWidth - 8));
    widget.style.setProperty("--pe-panel-left", `${left - bounds.left}px`);
  }

  function render() {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    const nextEditor = hostTarget === "desktop" ? getEditor?.() : undefined;
    const nextComposer = nextEditor?.closest(composerSelector);
    if (nextEditor !== editor || nextComposer !== composer) {
      mutation.disconnect();
      resize.disconnect();
      resize.observe(toolbar);
      editor = nextEditor;
      composer = nextComposer;
      if (composer) {
        mutation.observe(composer, { subtree: true, childList: true, attributes: true,
          attributeFilter: ["class","style","hidden","aria-hidden","aria-label","title","type","data-testid","disabled","inert"] });
        resize.observe(composer);
        resize.observe(editor);
      }
    }
    delete widget.dataset.aligned;
    if(shape){
      pending(false);
      release();delete widget.dataset.positioned;delete widget.dataset.edge;
      const y=Math.max(39,Math.min(view.innerHeight-39,railY*view.innerHeight));
      widget.style.setProperty("--pe-rail-y",y+"px");
      widget.style.setProperty("--pe-panel-room",Math.max(64,Math.max(y,view.innerHeight-y)-55)+"px");
      widget.toggleAttribute("data-panel-below",y<view.innerHeight/2);
      return;
    }
    widget.style.removeProperty("--pe-panel-room");
    if (!position || (placement==="inline" && !drag)) {
      delete widget.dataset.positioned;
      delete widget.dataset.edge;
      if (placement!=="floating" && align()){pending(false);fitPanel();}
      else {
        release();
        pending(hostTarget==="desktop" && placement==="inline");
      }
      return;
    }
    release();
    pending(false);
    const width = view.innerWidth;
    const height = view.innerHeight;
    const clamp = (value, max, margin) => Math.max(margin, Math.min(max - margin, value * max));
    const { edge, x, y } = position;
    widget.dataset.positioned = "";
    if (edge) widget.dataset.edge = edge;
    else delete widget.dataset.edge;
    widget.toggleAttribute("data-expanded", touchExpanded);
    const halfButton = Math.min(width / 2, Math.max(INSET, toolbar.offsetWidth / 2 + 4));
    widget.style.setProperty("--pe-dock-x", `${clamp(x, width, halfButton)}px`);
    widget.style.setProperty("--pe-dock-y", `${clamp(y, height, INSET)}px`);
    widget.dataset.panelSide = (edge === "left" || (!edge && x < 0.55)) ? "right" : "left";
    widget.toggleAttribute("data-panel-below", y < 0.4);
    fitPanel();
  }

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || placement==="inline") return;
    const rect = toolbar.getBoundingClientRect();
    suppressClick = false;
    delete widget.dataset.justDocked;
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, moved: false, previous: position, previousRailY:railY };
    button.setPointerCapture(event.pointerId);
  }, { signal });

  button.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    widget.dataset.dragging = "";
    touchExpanded = false;
    if(shape)railY=Math.max(0,Math.min(1,(drag.y+dy)/view.innerHeight));
    else position = { x: (drag.x + dx) / view.innerWidth, y: (drag.y + dy) / view.innerHeight, edge: null };
    render();
  }, { signal });

  button.addEventListener("pointerup", (event) => {
    if (event.pointerId !== drag?.id) return;
    if (drag.moved) {
      if(shape){
        suppressClick=true;
        try{view.localStorage.setItem(RAIL_Y,String(railY));}catch{}
      }else{
      const edge = event.clientX <= SNAP ? "left" : event.clientX >= view.innerWidth - SNAP ? "right" : null;
      position = { ...position, edge };
      widget.toggleAttribute("data-just-docked", Boolean(edge));
      suppressClick = true;
      try { view.localStorage.setItem(STORAGE, JSON.stringify(position)); } catch { /* Optional persistence. */ }
      }
    }
    drag = undefined;
    delete widget.dataset.dragging;
    render();
  }, { signal });

  button.addEventListener("pointercancel", () => {
    if (!drag) return;
    position = drag.previous;
    railY=drag.previousRailY;
    drag = undefined;
    delete widget.dataset.dragging;
    if (shape || position) render();
    else delete widget.dataset.positioned;
  }, { signal });

  button.addEventListener("click", (event) => {
    if (suppressClick) {
      suppressClick = false;
      event.stopImmediatePropagation();
      return;
    }
    if (hostTarget!=="desktop" && !shape && position?.edge && event.pointerType === "touch" && !touchExpanded) {
      touchExpanded = true;
      render();
      event.stopImmediatePropagation();
    }
  }, { capture: true, signal });
  button.addEventListener("pointerleave", () => { delete widget.dataset.justDocked; }, { signal });
  widget.ownerDocument.addEventListener("pointerdown", (event) => {
    if (touchExpanded && !event.composedPath().includes(widget)) {
      touchExpanded = false;
      render();
    }
  }, { capture: true, signal });
  function schedule() {
    if (!frame) frame = view.requestAnimationFrame(render);
  }
  resize.observe(toolbar);
  let retryTimer;
  function refreshAnchor(){
    failed=null;schedule();clearTimeout(retryTimer);
    retryTimer=view.setTimeout(()=>{failed=null;schedule();},320);
  }
  view.addEventListener("focus",refreshAnchor,{signal});
  widget.ownerDocument.addEventListener("visibilitychange",refreshAnchor,{signal});
  widget.ownerDocument.addEventListener("focusin",refreshAnchor,{signal});
  widget.ownerDocument.addEventListener("input",refreshAnchor,{signal});
  view.addEventListener("resize", schedule, { signal });
  view.addEventListener("scroll", schedule, { capture: true, passive: true, signal });
  view.visualViewport?.addEventListener("resize", schedule, { signal });
  view.visualViewport?.addEventListener("scroll", schedule, { signal });
  signal.addEventListener("abort", () => {
    release();stopStorage?.();clearTimeout(retryTimer);
    mutation.disconnect();
    resize.disconnect();
    if (frame) view.cancelAnimationFrame(frame);
  }, { once: true });
  render();
  return { schedule };
}
