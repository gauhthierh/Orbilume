'use strict';

// Monaco conserve le document complet dans son modèle. Son textarea interne
// ne contient que la saisie IME : le remplir tronquerait le programme.
function monacoOperation({ operation, value }) {
  const editors = (window.monaco?.editor?.getEditors?.() || []).filter(editor => {
    const node = editor.getDomNode();
    return node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  });
  if (editors.length !== 1) throw new Error('Un seul éditeur Monaco visible est attendu.');
  const editor = editors[0];
  const model = editor.getModel();
  if (!model) throw new Error('Le document Monaco est indisponible.');
  if (operation === 'read') return model.getValue();
  if (operation === 'focus') return editor.focus();
  if (editor.getOption(window.monaco.editor.EditorOption.readOnly)) throw new Error('Éditeur Monaco en lecture seule.');
  if (operation === 'write') {
    editor.executeEdits('comet-studio', [{ range: model.getFullModelRange(), text: value, forceMoveMarkers: true }]);
    if (model.getValue() !== value) throw new Error('Monaco n’a pas conservé le texte exact.');
    return;
  }
  throw new Error('Opération Monaco inconnue.');
}
function editorAccess(page, kind = 'textarea', selector = 'textarea.input-textarea:visible') {
  if (kind !== 'monaco') return page.locator(selector).first();
  return {
    waitFor: ({ timeout }) => page.waitForFunction(() => (window.monaco?.editor?.getEditors?.() || [])
      .filter(editor => editor.getDomNode()?.getClientRects().length && editor.getModel()).length === 1,
    undefined, { timeout, polling: 250 }),
    focus: () => page.evaluate(monacoOperation, { operation: 'focus' }),
    inputValue: () => page.evaluate(monacoOperation, { operation: 'read' }),
    fill: value => page.evaluate(monacoOperation, { operation: 'write', value })
  };
}
module.exports = { editorAccess, monacoOperation };
