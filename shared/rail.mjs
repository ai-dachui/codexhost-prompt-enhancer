export const railGlyph = {
  enhance: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13 3c1 5 3 7.5 8 9-5 1.3-7 4-8 9-1.2-5-3.3-7.7-8-9 4.7-1.5 6.8-4 8-9ZM5 2l.8 2.4 2.3.7-2.3.8L5 8.3l-.8-2.4-2.3-.8 2.3-.7Z"/></svg>',
  tools: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M14.5 6v12"/></svg>'
};

export function railStyle(settings) {
  return settings?.rightRailStyle === "vertical" ? "vertical" : "corner";
}

const toolPaths={
  library:'<rect x="3" y="4" width="5" height="16" rx="1"/><path d="m12 5 5-1 3 15-5 1z"/>',
  chat:'<path d="M5 4v16m5-14h9m-9 6h6m-6 6h9"/>',
  settings:'<path d="M3 7h5m5 0h8M3 17h10m5 0h3"/><circle cx="10.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  pin:'<path d="m14 3 7 7-3 1-3 5-3-3-6 6m3-9 5-3 1-3"/>',
  copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H4v13h2"/>',
  insert:'<path d="M20 5v6a3 3 0 0 1-3 3H4m4-4-4 4 4 4"/>'
};
export function toolIcon(name){
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+toolPaths[name]+'</svg>';
}

export function railPreview(shape) {
  return '<span class="pe-rail-frame pe-rail-preview" data-shape="'+shape+'" aria-hidden="true"><span class="pe-rail-main">'+railGlyph.enhance+'</span><span class="pe-rail-tools">'+railGlyph.tools+'</span></span>';
}
