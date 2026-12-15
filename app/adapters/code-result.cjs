'use strict';

function classifyCodeResult({ text = '', failedChecks = [], busy = false, platformAccepted = false }) {
  if (busy) return null;
  const details = [...new Set(failedChecks.map(value => value.trim()).filter(Boolean))];
  const lines = text.split(/\r?\n/).map(line => line.trim());
  for (let i = 0; i < lines.length; i++) {
    if (/Le compilateur .*refuse|Caractère inattendu|tests? (?:échou|raté)|vérification.*en échec|^(?:ÉCHEC|FAIL(?:ED)?|ERROR|ERREUR)\b|(?:Syntax|Type|Reference|Indentation|Name|Value|Runtime|Operational|Programming|Integrity)Error\b|erreur (?:de compilation|SQL|de syntaxe)|^\S+\.(?:py|js|ts|tsx|jsx|sql|go):\d+/i.test(lines[i])) {
      details.push(lines[i], lines[i + 1] || '');
    }
  }
  // Les tests actuels priment sur le statut global d'un exercice déjà réussi
  // lors d'une ancienne visite. Une absence d'erreur ne prouve pas la réussite.
  if (details.some(Boolean)) return { accepted: false, details: [...new Set(details.filter(Boolean))].join('\n').slice(0, 8000) };
  if (platformAccepted) return { accepted: true };
  if (lines.some(line => /^(?:Exercice (?:validé|réussi)|Tous les tests (?:sont )?réussis|Tous les tests passent)(?:\b|\s|!|:)/i.test(line))) {
    return { accepted: true };
  }
  return null;
}

// Callback autonome utilisé par Playwright. Exclure les consignes, le cours et
// le code : ils peuvent contenir littéralement « Exercice réussi » ou « ERROR ».
function readCodeResult() {
  const copy = document.body.cloneNode(true);
  const originalElements = [...document.body.querySelectorAll('*')];
  const copiedElements = [...copy.querySelectorAll('*')];
  originalElements.forEach((element, index) => {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') copiedElements[index].remove();
  });
  copy.querySelectorAll('textarea,pre,code,.monaco-editor,.left-panel,.sql-editor-wrap__panel,.sql-wb__result,.dev-session-brief,.dev-session-cours,.dev-session-consigne,.code-wb__docs,.pg-wb__docs,.pg-wb__panel,app-console-output,.pg-docs,.instructions,lg-quest-panel,ac-quest-panel,[wbDocsInstructions],[wbDocsCourse],[wbDocsSolution],script,style').forEach(element => element.remove());
  copy.querySelectorAll('p,div,section,article,li,header,footer,h1,h2,h3,h4,br').forEach(element => {
    element.prepend('\n'); element.append('\n');
  });
  return {
    text: copy.textContent || '',
    platformAccepted: [...document.querySelectorAll('.pg-wb__check--passed,.sql-wb__check--passed,vt-dev-session-container .results-panel.active .results-head.ok')].some(e=>e.getClientRects().length),
    failedChecks: [...document.querySelectorAll('.pf-check--failed,.pg-wb__check--failed,.sql-wb__check--failed,.ro-test--fail,.ro-runtime-error,ac-code-editor .feedback--ko,lg-code-editor .feedback--ko,vt-dev-session-container .results-panel.active .results-head.ko,vt-dev-session-container .result-item.ko,vt-dev-session-container .results-runtime-error')].filter(e => e.getClientRects().length).map(e => e.innerText),
    busy: [...document.querySelectorAll('lg-code-editor .btn-submit:disabled,ac-code-editor .btn-submit:disabled')].some(e=>e.getClientRects().length) || [...document.querySelectorAll('button')].some(e => e.getClientRects().length &&
      (e.getAttribute('aria-busy') === 'true' ||
        (e.disabled && /SOUMISSION|VÉRIFICATION|EXÉCUTION/i.test(e.innerText) && /EN COURS|\.\.\.|…/i.test(e.innerText))))
  };
}
function readSQLExecutionState() {
  const visible=e=>e.getClientRects().length>0;
  const run=[...document.querySelectorAll('.pg-wb__actions button,.sql-wb__actions button')].find(e=>/^\s*EXÉCUTER/i.test(e.innerText));
  return {busy:!run||run.disabled,
    note:[...document.querySelectorAll('.pg-wb__tabs-note')].map(e=>e.textContent).join('\n'),
    panel:[...document.querySelectorAll('.pg-wb__panel,.sql-wb__result')].filter(visible).map(e=>e.innerHTML).join('\n').slice(0,64000),
    error:[...document.querySelectorAll('.pg-wb__msg--error,.pg-wb__error-line,.sql-wb__result--err')].filter(visible).map(e=>e.innerText).join('\n').slice(0,8000)};
}
module.exports = { classifyCodeResult, readCodeResult, readSQLExecutionState };
