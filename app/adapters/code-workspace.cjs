'use strict';
const { editorAccess } = require('./editor-access.cjs');

const EXTENSIONS = Object.freeze({ go: 'Go', js: 'JavaScript', mjs: 'JavaScript', ts: 'TypeScript', tsx: 'TSX', jsx: 'JSX', py: 'Python', sql: 'SQL', html: 'HTML', css: 'CSS', json: 'JSON' });
function normalizeLanguage(text) {
  const value = String(text || '').trim();
  if (/^(Go|Golang)(?:\s|·|$)/i.test(value)) return 'Go';
  if (/python/i.test(value)) return 'Python';
  if (/tsx|react/i.test(value)) return 'TSX';
  if (/jsx/i.test(value)) return 'JSX';
  if (/typescript/i.test(value)) return 'TypeScript';
  if (/javascript|\bjs\b/i.test(value)) return 'JavaScript';
  if (/sql|postgres/i.test(value)) return 'SQL';
  if (/html/i.test(value)) return 'HTML';
  if (/css/i.test(value)) return 'CSS';
  return null;
}
function parseFilePlan(response, files) {
  const raw = response.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] || response.slice(response.indexOf('{'), response.lastIndexOf('}') + 1);
  const plan = JSON.parse(raw);
  if (!plan || !Array.isArray(plan.files) || plan.files.length > files.length) throw new Error('Plan de fichiers invalide : tableau files attendu.');
  const seen = new Set();
  for (const item of plan.files) {
    if (!item || typeof item.name !== 'string' || !files.some(file => file.name === item.name) || seen.has(item.name)) {
      throw new Error('Fichier inconnu ou dupliqué dans la réponse. Utilise les noms exacts fournis.');
    }
    if (typeof item.content !== 'string' || item.content.length > 500000 || item.content.includes('\u0000')) {
      throw new Error('Contenu de fichier invalide. Une chaîne complète est attendue.');
    }
    seen.add(item.name);
  }
  return plan.files;
}

async function describeWorkspace(page) {
  return page.evaluate(() => {
    const visible = e => !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
    const monaco = (window.monaco?.editor?.getEditors?.() || []).filter(e => e.getDomNode() && visible(e.getDomNode()));
    const label = document.querySelector('.code-identity__lang')?.innerText.trim() ||
      document.querySelector('app-highlighted-textarea[language]')?.getAttribute('language') || monaco[0]?.getModel()?.getLanguageId() || '';
    const filenamePattern = /^[\p{L}\p{N}_.@()/-]+\.(?:go|js|mjs|ts|tsx|jsx|py|sql|html|css|json)$/iu;
    const validFilename = name => filenamePattern.test(name) && !name.startsWith('/') && !name.split('/').includes('..');
    const buttons = [...document.querySelectorAll('button,[role="tab"]')].filter(visible);
    const files = [];
    const issues = [];
    for (const button of buttons) {
      const text = button.innerText.trim();
      if (/^(Fermer|Close)\b/i.test(button.getAttribute('aria-label') || button.title || '')) continue;
      const candidate = [button.getAttribute('title'), button.getAttribute('aria-label'), text]
        .filter(Boolean).map(value => value.replace(/\s*[×✕]\s*$/, '').trim())
        .find(value => filenamePattern.test(value)) || '';
      if (!validFilename(candidate)) continue;
      if (files.some(file => file.name === candidate)) continue;
      files.push({ name: candidate, button: text, title: button.getAttribute('title') || null,
        role: button.getAttribute('role') === 'tab' ? 'tab' : 'button',
        ariaLabel: button.getAttribute('aria-label') || null, disabled: button.disabled === true });
    }
    for (const item of [...document.querySelectorAll('.node.file')].filter(visible)) {
      const name = item.querySelector('.label')?.textContent.trim();
      if (!name || !validFilename(name) || files.some(file => file.name === name)) continue;
      // Un nom de feuille ne suffit pas à identifier un fichier imbriqué.
      if (item.parentElement.closest('.node')) { issues.push('Arborescence imbriquée : chemin complet non identifié pour ' + name); continue; }
      files.push({ name, treeLabel: name });
    }
    for (const tab of [...document.querySelectorAll('div.file-tab[title]')].filter(visible)) {
      const name = tab.title;
      if (validFilename(name) && !files.some(file => file.name === name)) files.push({ name, tabTitle: name });
    }
    const editors = [...document.querySelectorAll('textarea.input-textarea')].filter(visible);
    // Un en-tête non cliquable (main.go, main.py...) nomme le fichier unique.
    // Il ne faut pas l'inventer à partir du langage si le vrai nom est affiché.
    const filenames = [...document.querySelectorAll('main *, .code-wb *, .pg-wb__editor-bar *')].filter(e => visible(e) && !e.children.length &&
      !e.closest('pre,code,textarea,.code-wb__docs,.instructions')).map(e => e.textContent.trim())
      .filter(validFilename);
    const sqlName = document.querySelector('.pg-wb__editor-bar code')?.textContent.trim();
    if (sqlName && validFilename(sqlName)) filenames.push(sqlName);
    const onboardingName = document.querySelector('lg-code-editor .filename code, ac-code-editor .filename code')?.textContent.trim();
    if (onboardingName && validFilename(onboardingName)) filenames.push(onboardingName);
    if (!files.length && new Set(filenames).size === 1) files.push({ name: filenames[0] });
    // Certains ateliers affichent le nom du fichier unique dans un bouton
    // désactivé. C'est une étiquette, pas un onglet sur lequel cliquer.
    if (files.length === 1 && files[0].disabled) files[0].labelOnly = true;
    return { label, files, issues, editorCount: editors.length + monaco.length, editorKind: monaco.length ? 'monaco' : 'textarea',
      readOnly: editors.some(e => e.readOnly || e.disabled) || monaco.some(e => e.getOption(window.monaco.editor.EditorOption.readOnly)) };
  });
}

async function selectFile(page, file, editorKind = 'textarea') {
  if (file.treeLabel || file.tabTitle) {
    const target = file.treeLabel
      ? page.locator('.node.file').filter({ has: page.getByText(file.treeLabel, { exact: true }) }).first().locator('.label')
      : page.locator('div.file-tab').filter({ has: page.getByText(file.tabTitle, { exact: true }) }).first().locator('.file-tab-label');
    await target.click({ timeout: 15000 });
    await page.waitForFunction(({treeLabel,tabTitle}) => treeLabel
      ? [...document.querySelectorAll('.node.file')].some(e => e.querySelector('.label')?.textContent.trim() === treeLabel && e.getAttribute('aria-selected') === 'true')
      : [...document.querySelectorAll('div.file-tab')].some(e => e.title === tabTitle && e.classList.contains('active')),
    file, { timeout: 15000, polling: 250 });
    await editorAccess(page, editorKind).waitFor({ state: 'visible', timeout: 15000 });
    return;
  }
  if (file.labelOnly || (!file.button && !file.title && !file.ariaLabel)) return;
  if (file.disabled) throw Object.assign(new Error('Cet onglet de fichier est désactivé : ' + file.name), {code:'YQUEST_WORKSPACE_UNSUPPORTED'});
  const selector = file.title ? page.getByTitle(file.title, { exact: true })
    : page.getByRole(file.role || 'button', { name: file.ariaLabel || file.button, exact: true });
  const button = selector.filter({ visible: true }).first();
  await button.click({ timeout: 15000 });
  // Si l'interface expose un état d'onglet, attendre sa confirmation plutôt
  // que la présence d'un textarea qui peut encore contenir le fichier précédent.
  if (await button.getAttribute?.('aria-selected') !== null && await button.getAttribute?.('aria-selected') !== undefined) {
    await page.waitForFunction(({ role, title, label, text }) => {
      const candidate = [...document.querySelectorAll(role === 'tab' ? '[role="tab"]' : 'button')]
        .find(e => e.getClientRects().length && (title ? e.title === title : label ? e.getAttribute('aria-label') === label : e.innerText.trim() === text));
      return candidate?.getAttribute('aria-selected') === 'true';
    }, { role: file.role, title: file.title, label: file.ariaLabel, text: file.button }, { timeout: 15000, polling: 250 });
  }
  await editorAccess(page, editorKind).waitFor({ state: 'visible', timeout: 15000 });
}

async function readWorkspace(page) {
  let description = await describeWorkspace(page);
  if (description.editorCount === 0 && await page.locator('app-pg-workbench, app-sql-workbench, .dev-session-consigne').count() > 0) {
    const editorTab=page.getByRole('button',{name:/^(WORKBENCH|ÉDITEUR|SQL)$/i}).filter({visible:true}).first();
    if(await editorTab.isVisible()) {
      await editorTab.click({timeout:15000});
      await page.waitForFunction(()=>[...document.querySelectorAll('textarea.input-textarea,.monaco-editor')].some(e=>e.getClientRects().length),undefined,{timeout:15000,polling:250});
      description=await describeWorkspace(page);
    }
  }
  if (description.issues?.length) throw Object.assign(new Error(description.issues.join('\n')), {code: 'YQUEST_WORKSPACE_UNSUPPORTED', workspace: description});
  if (description.editorCount !== 1 || description.readOnly) throw Object.assign(new Error('Atelier de code : un éditeur actif unique et modifiable est attendu.'),
    { code: 'YQUEST_WORKSPACE_UNSUPPORTED', workspace: description });
  const language = normalizeLanguage(description.label);
  if (!language && !description.files.length) throw Object.assign(new Error('Langage de l’atelier non identifié.'),
    { code: 'YQUEST_WORKSPACE_UNSUPPORTED', workspace: description });
  const extension = Object.keys(EXTENSIONS).find(ext => EXTENSIONS[ext] === language) || 'txt';
  const files = description.files.length ? description.files : [{ name: `main.${extension}` }];
  for (const file of files) {
    await selectFile(page, file, description.editorKind);
    file.language = EXTENSIONS[file.name.split('.').at(-1).toLowerCase()] || language;
    file.content = await editorAccess(page, description.editorKind).inputValue();
  }
  return { language: language || files[0].language, files, editorKind: description.editorKind };
}

async function readSQLContext(page, checkpoint=async()=>{}) {
  const context=(await page.locator('.pg-wb__tree:visible,.pg-wb__tabs-note:visible,.pg-wb__panel:visible,.sql-wb__sidebar:visible,.sql-wb__result:visible').allTextContents());
  const scope=page.locator('app-sql-workbench');
  const tables=scope.locator('.sql-wb__table-item');
  const count=await tables.count();
  if(count) {
    try {
      // Structure est une lecture du schéma déjà chargé, sans exécuter Browse.
      await scope.getByRole('button',{name:/^STRUCTURE$/i}).click({timeout:15000});
      for(let index=0;index<count;index++) {
        await checkpoint();await tables.nth(index).click({timeout:15000});
        context.push((await scope.locator('.sql-wb__panel:visible').allTextContents()).join('\n'));
      }
    } finally {
      await scope.getByRole('button',{name:/^SQL$/i}).click({timeout:15000});
      await editorAccess(page,'monaco').waitFor({timeout:15000});
    }
  }
  return context.join('\n');
}

async function solveWorkspace(page, assistant, report, { readInstructions, request, insert, validate, backup, checkpoint = async () => {}, prepare = async () => {} }) {
  const row = report.steps.codeWorkspace = { success: false, attempts: [] };
  let feedback = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    await checkpoint();
    await prepare(page,row);
    const instructions = await readInstructions(page, report);
    const workspace = await readWorkspace(page);
    row.language = workspace.language;
    const entry = { number: attempt + 1, files: [] }; row.attempts.push(entry);
    row.sourceFiles = workspace.files.map(({ name, language, content }) => ({ name, language, characters: content.length }));
    const prompt = JSON.stringify({ language: workspace.language, instructions,
      files: workspace.files.map(({ name, language, content }) => ({ name, language, content })),
      previousError: feedback || undefined,
      executionContext: workspace.language === 'SQL'
        ? await readSQLContext(page,checkpoint) : undefined });
    try {
      const response = await request(assistant, prompt, 'files');
      await checkpoint();
      const plan = parseFilePlan(response, workspace.files);
      await backup(workspace);
      for (const change of plan) {
        await checkpoint();
        const original = workspace.files.find(file => file.name === change.name);
        await selectFile(page, original, workspace.editorKind);
        const editor = editorAccess(page, workspace.editorKind);
        if (await editor.inputValue() !== original.content) throw new Error('Un fichier a changé depuis sa lecture. Insertion annulée.');
        const insertion = await insert(page, change.content, { previousSource: original.content, selector: 'textarea.input-textarea:visible', editorKind: workspace.editorKind });
        if (!insertion.contentMatches || await editor.inputValue() !== change.content) throw new Error('Le contenu inséré diffère de la solution.');
        entry.files.push({ name: change.name, insertion });
      }
      // Vérifier à nouveau chaque fichier après les changements d'onglet.
      await prepare(page,row);
      for (const file of workspace.files) {
        await selectFile(page, file, workspace.editorKind);
        const expected = plan.find(change => change.name === file.name)?.content ?? file.content;
        if (await editorAccess(page, workspace.editorKind).inputValue() !== expected) throw new Error('Le fichier ne conserve pas le contenu attendu : ' + file.name);
      }
      await checkpoint();
      entry.validation = await validate(page, { kind: 'code', execute: plan.length > 0 });
      if (entry.validation?.accepted !== true) throw Object.assign(new Error('YQuest n’a pas confirmé la réussite de cet atelier.'), { code: 'YQUEST_VALIDATION_UNCONFIRMED' });
      entry.success = row.success = true;
      return row;
    } catch (error) {
      entry.error = error.message;
      if (error.code === 'YQUEST_VALIDATION_FAILED' || error instanceof SyntaxError || /Plan de fichiers|Fichier inconnu|Contenu de fichier/.test(error.message)) {
        feedback = error.details || error.message;
        if (attempt < 2) continue;
      }
      throw error;
    }
  }
}
module.exports = { EXTENSIONS, normalizeLanguage, parseFilePlan, describeWorkspace, selectFile, readWorkspace, readSQLContext, solveWorkspace };
