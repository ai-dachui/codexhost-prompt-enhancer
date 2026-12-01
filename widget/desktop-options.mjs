import { toolIcon } from "../shared/rail.mjs";

// Use the actual request controls in the workbench, with one focus target per setting.
export function desktopOptions(doc,{templateButton,historyToggle,historyDetails,historyNote,catalog,error,preview,insert}){
  const root=doc.createElement("section");
  root.className="pe-desktop-options";
  root.innerHTML=`
    <div class="pe-pref-template"><div data-slot="template"></div><div data-template-list hidden></div></div>
    <label class="pe-pref-history">
      <span class="pe-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 11a8 8 0 1 1 1.6 6M4 5v6h6m2-4v5l3 2"/></svg></span>
      <span data-text="context"></span><span class="pe-switch"></span>
    </label>
    <div class="pe-pref-history-detail"></div>
    <div class="pe-options-foot"></div>
    <small role="status" data-option-status hidden></small>`;
  const q=s=>root.querySelector(s);
  templateButton.className="pe-template-selector";
  templateButton.innerHTML='<span class="pe-option-icon" aria-hidden="true">'+toolIcon("library")+'</span><span data-text="rewriteTemplate"></span><span data-selected-template></span><i aria-hidden="true"></i>';
  q('[data-slot="template"]').replaceChildren(templateButton);
  q("[data-template-list]").append(catalog,error);
  historyToggle.setAttribute("role","switch");
  q(".pe-switch").append(historyToggle);
  q(".pe-pref-history-detail").append(historyNote,historyDetails);
  const confirm=doc.createElement("button");
  confirm.type="button";confirm.className="pe-primary";confirm.dataset.confirmHistory="";confirm.dataset.text="confirmHistory";confirm.hidden=true;
  q(".pe-pref-history-detail").append(confirm);
  insert.dataset.text="openPromptLibrary";
  q(".pe-options-foot").append(insert,preview);
  return root;
}
