import { captureDraft, readDraft, eligible, writeDraft } from "../shared/draft.mjs";
import { readReferencePlan, referencesIntact } from "../shared/references.mjs";

export function prepareInsertion(editor, target, range, signal, same, composing) {
  if (!editor || !eligible(editor, target) || composing.has(editor)) return null;
  const doc = editor.ownerDocument;
  const snapshot = captureDraft(editor, target, signal);
  const original = snapshot.text;
  const locks = readReferencePlan(editor, original, "zh").locks;
  let selection, start, end;
  // Range.toString does not represent block separators. Only accept a range
  // when its plain-text offsets reproduce the editor's canonical text.
  if (range && editor.contains(range.commonAncestorContainer)) {
    const prefix = doc.createRange(), suffix = doc.createRange();
    prefix.selectNodeContents(editor); suffix.selectNodeContents(editor);
    prefix.setEnd(range.startContainer, range.startOffset);
    suffix.setStart(range.endContainer, range.endOffset);
    const before = prefix.toString(), after = suffix.toString();
    if (before + range.toString() + after === original) {
      selection = range.cloneRange(); start = before.length; end = original.length - after.length;
    }
  }
  const intact = () => same() && !signal.aborted && !composing.has(editor) && snapshot.unchanged() && referencesIntact(editor, locks);
  return {
    label: locks.length ? null : selection ? "插入草稿" : "追加到末尾",
    dispose: snapshot.dispose,
    async apply(body) {
      if (!intact() || locks.length) return null;
      const position = selection || doc.createRange();
      if (!selection) { position.selectNodeContents(editor); position.collapse(false); start = end = original.length; }
      const expected = original.slice(0,start) + body + original.slice(end);
      editor.focus({preventScroll:true});
      if (!intact() || !editor.contains(position.commonAncestorContainer)) return null;
      const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(position);
      if (!intact() || !doc.execCommand("insertText", false, body)) return null;
      await new Promise(resolve => setTimeout(resolve, 50));
      if (!same() || signal.aborted || readDraft(editor,target) !== expected) return null;
      const after = captureDraft(editor, target, signal);
      return { dispose: after.dispose, async undo() {
        const canUndo = () => same() && after.unchanged() && !composing.has(editor);
        if (!canUndo()) return false;
        // Use the editor's own undo when the original was empty.
        if (!original) {
          editor.focus({preventScroll:true});
          if (!canUndo() || !doc.execCommand("undo")) return false;
        } else if (!await writeDraft(editor, original, canUndo, target)) return false;
        return same() && readDraft(editor,target) === original;
      } };
    },
  };
}
