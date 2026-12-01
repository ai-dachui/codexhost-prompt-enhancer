const favoritesHost = "[data-codexhost-mainline-favorites]";
const gap = 8;
const inset = 4;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

// The Second Brain desktop adapter mounts a zero-sized host on document.body.
// Measure the actual action in its open shadow root; observe only while displayed.
export function trackSelectionPosition(button, signal) {
  const doc = button.ownerDocument, view = doc.defaultView;
  let frame = 0, range, peers = [];
  const resize = new view.ResizeObserver(schedule);
  const changes = new view.MutationObserver(schedule);
  const mounts = new view.MutationObserver(records => {
    if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n.matches?.(favoritesHost)))) connect();
  });

  function connect() {
    changes.disconnect();
    resize.disconnect();
    peers = [];
    for (const host of doc.querySelectorAll(favoritesHost)) {
      const shadow = host.shadowRoot;
      if (!shadow) continue;
      const peer = shadow.querySelector("button.fav");
      if (!peer) continue;
      peers.push(peer);
      resize.observe(peer);
      changes.observe(peer, {attributes:true, attributeFilter:["hidden","style","class"]});
    }
    schedule();
  }
  function schedule() {
    if (range && !frame) frame = view.requestAnimationFrame(place);
  }
  function place() {
    frame = 0;
    if (!range || button.hidden || !range.commonAncestorContainer.isConnected) return;
    const rect = range.getBoundingClientRect();
    const {width,height} = button.getBoundingClientRect();
    const maxX = view.innerWidth - width - inset, maxY = view.innerHeight - height - inset;
    const x = clamp(rect.left, inset, maxX);
    const occupied = peers.map(el => el.getBoundingClientRect()).filter(r => r.width && r.height);
    const above = [x,rect.top - height - gap], below = [x,rect.bottom + gap];
    const candidates = peers.length ? [below,above] : [above,below];
    for (const p of occupied) {
      const y = clamp(p.top + (p.height - height) / 2, inset, maxY);
      candidates.push([p.right + gap,y], [p.left - width - gap,y],
        [x,p.bottom + gap], [x,p.top - height - gap]);
    }
    candidates.push([x,clamp(above[1],inset,maxY)], [x,clamp(below[1],inset,maxY)]);
    const spot = candidates.find(([left,top]) => left >= inset && left <= maxX && top >= inset && top <= maxY &&
      occupied.every(p => left + width + gap <= p.left || left >= p.right + gap ||
        top + height + gap <= p.top || top >= p.bottom + gap));
    if (!spot) {
      // Only relevant for a viewport too small to fit both actions.
      button.style.visibility = "hidden";
      return;
    }
    button.style.visibility = "";
    button.style.left = spot[0] + "px";
    button.style.top = spot[1] + "px";
  }
  function clear() {
    range = null;
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    mounts.disconnect(); changes.disconnect(); resize.disconnect();
    peers = [];
    button.style.visibility = "";
  }
  signal.addEventListener("abort",clear,{once:true});
  return {
    show(nextRange) {
      if (!range) {
        mounts.observe(doc.body,{childList:true});
        connect();
      }
      range = nextRange;
      if (frame) view.cancelAnimationFrame(frame);
      place();
    },
    clear
  };
}
