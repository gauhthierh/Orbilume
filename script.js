
'use strict';

const { chromium } = require('playwright');
const { performance } = require('node:perf_hooks');
const { writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DASHBOARD_URL, ensureCometRunning, selectCourseFromEvents } = require('./startup');
const { openBackgroundPage } = require('./app/background-page.cjs');
const { ensureAssistantPanel } = require('./assistant-panel');
const { normalizeCDPUrl } = require('./app/connection.cjs');
const { normalizeLanguage, describeWorkspace, solveWorkspace } = require('./app/adapters/code-workspace.cjs');
const { classifyCodeResult, readCodeResult, readSQLExecutionState } = require('./app/adapters/code-result.cjs');
const { watchRateLimits } = require('./app/adapters/platform-network.cjs');
const { editorAccess } = require('./app/adapters/editor-access.cjs');
const { ensureDevelopmentDependencies } = require('./app/adapters/development-dependencies.cjs');
const { scrollTarget, pointerClick } = require('./app/adapters/pointer-action.cjs');
const {ensureAuthenticated}=require('./app/authentication.cjs');

const CONFIG = Object.freeze({
  cdpUrl: process.env.CDP_URL || 'http://localhost:9222',
  mainDomains: ['vimtails.fr', 'localhost'],

  instructionsSelector: '.instructions, main',
  assistantInputSelector:
    'textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]',
  assistantCodeSelector: 'pre code',

  verifySelector: 'button:has-text("VÉRIFIER"), button:has-text("SOUMETTRE")',

  timeoutMs: 15000,
  transitionTimeoutMs: 60000,
  assistantWaitMs: 9000,
  assistantTimeoutMs: 120000,
  maxCodeCorrections: 2,
  maxQuestionCorrections: 2,

  minCharDelayMs: 55,
  maxCharDelayMs: 125,
  minLineDelayMs: 400,
  maxLineDelayMs: 750,

  mouseSteps: 30,
  mouseOffsetPx: 4
});

const DATA_DIR = process.env.COMET_DATA_DIR || __dirname;
let activeSignal;
let activeRateLimitCheck;
function cancelledError() { return Object.assign(new Error('Session arrêtée.'), { code: 'USER_CANCELLED' }); }
function checkCancellation() {
  if (activeSignal?.aborted) throw cancelledError();
  activeRateLimitCheck?.();
}
const wait = ms => new Promise((resolve, reject) => {
  if (activeSignal?.aborted) return reject(cancelledError());
  const signal = activeSignal;
  const abort = () => { clearTimeout(timer); reject(cancelledError()); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
});

const randomBetween = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

// ============================================================
// 1. IDENTIFICATION DE LA PAGE PRINCIPALE
// ============================================================

function isMainPage(page) {
  try {
    const url = new URL(page.url());

    return ['http:', 'https:'].includes(url.protocol) &&
      CONFIG.mainDomains.some(domain =>
        url.hostname === domain ||
        url.hostname.endsWith(`.${domain}`)
      );
  } catch {
    return false;
  }
}

// ============================================================
// 2. DIAGNOSTIC DES CIBLES CDP
// ============================================================

async function getCDPTargets(browser) {
  const session = await browser.newBrowserCDPSession();

  try {
    const { targetInfos } = await session.send(
      'Target.getTargets'
    );

    return targetInfos.map(target => ({
      type: target.type,
      url: target.url,
      attached: target.attached,
      targetId: target.targetId
    }));
  } finally {
    await session.detach().catch(() => {});
  }
}

// ============================================================
// 3. RECHERCHE DE LA SIDEBAR
// ============================================================

async function findAssistantSurface(browser, pagePrincipale, expectedUrl) {
  const pages = browser.contexts()
    .flatMap(context => context.pages());

  const candidates = [];

  // Recherche parmi les autres onglets.
  for (const page of pages) {
    if (page === pagePrincipale || page.isClosed()) {
      continue;
    }

    candidates.push({
      surface: page,
      description: `page: ${page.url()}`
    });
  }

  // Recherche dans les iframes accessibles.
  for (const page of pages) {
    if (page.isClosed()) continue;

    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;

      candidates.push({
        surface: frame,
        description: `iframe: ${frame.url()}`
      });
    }
  }

  candidates.sort((a, b) =>
    Number(b.surface.url().includes('/sidecar')) -
    Number(a.surface.url().includes('/sidecar')));

  // Ne jamais utiliser le champ d'un onglet sans rapport avec Perplexity.
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate.surface.url());
      if (url.hostname !== 'perplexity.ai' &&
          !url.hostname.endsWith('.perplexity.ai')) continue;
      if (!url.pathname.startsWith('/sidecar')) continue;
      if (expectedUrl && candidate.surface.url() !== expectedUrl) continue;
      const input = candidate.surface
        .locator(CONFIG.assistantInputSelector.split(',').map(selector =>
          `${selector.trim()}:visible`).join(','))
        .first();

      if (await input.isVisible()) {
        return candidate;
      }
    } catch {
      // Une iframe peut être détachée.
    }
  }

  return null;
}

// ============================================================
// 4. CONNEXION CDP
// ============================================================

function isTransientConnectionError(error) {
  return /Target (?:page, context or browser|closed)|has been closed|Page closed|Browser.*disconnected|Execution context was destroyed|Cannot find context|Frame was detached|Navigating frame was detached|ERR_ABORTED|ECONNRESET|ECONNREFUSED|WebSocket.*closed/i.test(error.message || '');
}

async function findYQuestPage(browser, { choose, waitForRestore = true, timeoutMs = CONFIG.timeoutMs, diagnostics = {} } = {}) {
  const deadline = performance.now() + timeoutMs;
  diagnostics.scans = 0;
  diagnostics.closedPagesSkipped = 0;
  do {
    checkCancellation();
    if (browser.isConnected?.() === false) throw new Error('Browser disconnected during startup');
    diagnostics.scans++;
    // La restauration de Comet remplace parfois une cible entre isClosed et
    // title/isVisible. Une nouvelle passe doit récupérer de nouveaux objets Page.
    const pages = browser.contexts().flatMap(context => context.pages());
    const candidates = [];
    for (const page of pages) {
      if (page.isClosed() || !isMainPage(page)) continue;
      try {
        const title = await page.title();
        const matches = /yquest/i.test(page.url()) || /yquest/i.test(title) ||
          await page.getByRole('link', { name: 'YQUEST', exact: true }).isVisible();
        if (matches && !page.isClosed()) {
          if (!choose) return page;
          candidates.push({ page, title });
        }
      } catch (error) {
        checkCancellation();
        if (!isTransientConnectionError(error) && !page.isClosed()) throw error;
        if (!diagnostics.closedPagesSkipped) console.error('Comet restaure ses onglets. Recherche de la page YQuest active…');
        diagnostics.closedPagesSkipped++;
        diagnostics.lastTransientError = error.message;
      }
    }
    if (candidates.length === 1) return candidates[0].page;
    if (candidates.length > 1) {
      const choices = candidates.map(({page, title}, index) => ({
        title: (title || 'YQuest') + ' · onglet ' + (index + 1),
        level: new URL(page.url()).pathname,
        action: 'Utiliser cet onglet', joined: true, index
      }));
      const selected = await choose(choices);
      if (!choices.includes(selected) || candidates[selected.index].page.isClosed()) {
        throw new Error('Cet onglet YQuest a été fermé. Relancez la sélection.');
      }
      return candidates[selected.index].page;
    }
    if (!waitForRestore && !diagnostics.closedPagesSkipped) break;
    await wait(250);
  } while (performance.now() < deadline);
  checkCancellation();
  return null;
}

async function connectToTarget(report, { chooseCourse = true, choose, allCourses = false, prepareAssistant = false, onBrowser = () => {}, onOwnedPage = () => {} } = {}) {
  await ensureCometRunning(report, { cdpUrl: CONFIG.cdpUrl });
  const cdpUrl = normalizeCDPUrl(CONFIG.cdpUrl);
  console.error('Connexion à YQuest…');
  let browser;
  let pagePrincipale;
  const connection = report.steps.connection = { success: false, cdpUrl, noDefaults: true, attempts: [] };
  // Ces reprises ne concernent que la connexion et la lecture initiales.
  // La sélection, l'inscription et la résolution ne sont jamais rejouées ici.
  for (let attempt = 0; attempt < 3; attempt++) {
    checkCancellation();
    const row = { number: attempt + 1, success: false, discovery: {} };
    connection.attempts.push(row);
    try {
      // Comet ne prend pas toujours en charge Browser.setDownloadBehavior.
      // Garder ses réglages natifs évite cette commande lors de l'attachement.
      browser = await chromium.connectOverCDP(cdpUrl, { timeout: CONFIG.timeoutMs, noDefaults: true });
      onBrowser(browser);
      checkCancellation();
      if (!allCourses) {
        pagePrincipale = await findYQuestPage(browser, {
          choose, waitForRestore: !chooseCourse || Boolean(report.startup?.started), diagnostics: row.discovery
        });
      }
      if (!pagePrincipale && (chooseCourse || allCourses)) {
        pagePrincipale = await openBackgroundPage(browser, activeSignal);
        if (allCourses) onOwnedPage(pagePrincipale);
        await pagePrincipale.goto(DASHBOARD_URL, { waitUntil: 'domcontentloaded', timeout: CONFIG.timeoutMs });
      }
      if (!pagePrincipale) throw Object.assign(new Error('Page YQuest introuvable parmi les onglets Comet.'),
        { code: 'YQUEST_PAGE_NOT_FOUND' });
      // Confirmer que le document existe encore avant de rendre la connexion.
      await pagePrincipale.locator('body').waitFor({ state: 'attached', timeout: CONFIG.timeoutMs });
      checkCancellation();
      row.success = true;
      break;
    } catch (error) {
      row.error = error.message;
      if (allCourses) await pagePrincipale?.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      browser = undefined;
      pagePrincipale = undefined;
      checkCancellation();
      if (!isTransientConnectionError(error)) throw error;
      if (attempt === 2) {
        throw Object.assign(new Error('La connexion à Comet s’est interrompue pendant la restauration des onglets après 3 tentatives. ' + error.message),
          { code: 'COMET_CONNECTION_LOST', cause: error });
      }
      console.error(`Connexion interrompue pendant le démarrage de Comet. Reconnexion ${attempt + 2}/3…`);
      await wait(500);
    }
  }

  try {
    await ensureAuthenticated(pagePrincipale,'yquest',{diagnostics:report.authentication={},checkpoint:async()=>checkCancellation(),signal:activeSignal});
    // Préparer le panneau dès le démarrage, avant le menu des parcours, sur
    // Windows comme sur Mac. Aucune requête n'est envoyée à cette étape.
    if (prepareAssistant && ['win32', 'darwin'].includes(process.platform) && process.env.COMET_ASSISTANT_MODE !== 'manual') {
      await ensureAssistantPanel(browser, pagePrincipale, report);
    }
    if (chooseCourse && !allCourses) await selectCourseFromEvents(pagePrincipale, report, { choose });
    connection.success = true;
    connection.pageUrl = pagePrincipale.url();
    return { browser, pagePrincipale };
  } catch (error) {
    if (allCourses) await pagePrincipale.close().catch(() => {});
    await browser.close().catch(() => {});
    throw error;
  }
}

async function discoverAssistant(browser, pagePrincipale, report) {
    await ensureAssistantPanel(browser, pagePrincipale, report);
    const pages = browser.contexts().flatMap(context => context.pages());
    let assistant = await findAssistantSurface(
      browser,
      pagePrincipale,
      report.assistantPanel.url
    );

    if (!assistant) {
      const deadline = performance.now() + CONFIG.timeoutMs;
      while (!assistant && performance.now() < deadline) {
        await wait(500);
        assistant = await findAssistantSurface(browser, pagePrincipale, report.assistantPanel.url);
      }
    }

    if (!assistant) {
      const targets = await getCDPTargets(browser)
        .catch(error => [{
          type: 'diagnostic_error',
          url: error.message
        }]);

      report.steps.assistantDiscovery = {
        success: false,
        pages: pages.map(page => page.url()),
        targets,
        reason:
          'Aucune page ou iframe accessible contenant ' +
          'un champ de saisie visible.'
      };

      throw new Error(
        'Sidebar Comet inaccessible via Playwright. ' +
        'Consulte steps.assistantDiscovery.targets ' +
        'dans le rapport JSON.'
      );
    }

    report.steps.assistantDiscovery = {
      success: true,
      location: assistant.description
    };

    return assistant.surface;
}

// ============================================================
// 5. EXTRACTION DE LA CONSIGNE
// ============================================================

async function readCompleteEditorSource(pagePrincipale, report) {
  const editor = pagePrincipale.locator('textarea.input-textarea').first();
  if (!await editor.count()) throw new Error('Code source de l’exercice inaccessible.');
  let code = await editor.inputValue();
  try {
    prepareGoSolution(code);
  } catch (error) {
    if (/Contrôle Go indisponible/.test(error.message)) throw error;
    // Sauvegarder une saisie interrompue avant de retrouver le code de départ.
    const directory = path.join(DATA_DIR, 'backups');
    mkdirSync(directory, { recursive: true });
    const backupPath = path.join(directory, `editor-${Date.now()}.json`);
    writeFileSync(backupPath, JSON.stringify({ url: pagePrincipale.url(), code }, null, 2));
    const reset = pagePrincipale.getByRole('button', { name: /^RÉINITIALISER$/i }).filter({ visible: true }).first();
    const confirm = pagePrincipale.locator('[role="dialog"], [role="alertdialog"]').filter({ hasText: /réinitialis/i }).first();
    if (!await confirm.isVisible()) {
      if (!await reset.isVisible()) throw new Error('Code initial incomplet. Sauvegarde : ' + backupPath);
      await reset.click({ timeout: CONFIG.timeoutMs });
      await pagePrincipale.waitForFunction(previous => {
        const editor = document.querySelector('textarea.input-textarea');
        return (editor && editor.value !== previous) ||
          Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some(dialog =>
            dialog.getClientRects().length && /réinitialis/i.test(dialog.innerText));
      }, code, { timeout: CONFIG.timeoutMs });
    }
    if (await confirm.isVisible()) {
      await confirm.getByRole('button', { name: /^(RÉINITIALISER|CONFIRMER)$/i }).click();
    }
    await pagePrincipale.waitForFunction(previous => {
      const editor = document.querySelector('textarea.input-textarea');
      return editor && editor.value && editor.value !== previous;
    }, code, { timeout: CONFIG.timeoutMs });
    code = await editor.inputValue();
    prepareGoSolution(code);
    if (report) report.steps.sourceRecovery = { success: true, backupPath, characters: code.length };
  }
  return code;
}

async function extractInstructions(pagePrincipale, report) {
  const language = pagePrincipale.locator('.code-identity__lang').first();
  if (await language.count() && !/^(Go|Golang)(?:\s|·|$)/i.test((await language.innerText()).trim())) {
    throw new Error('Parcours ouvert, mais ce langage n’est pas pris en charge par le résolveur Go actuel. Aucun code n’a été remplacé.');
  }
  const code = await readCompleteEditorSource(pagePrincipale, report);
  // Réinitialiser un code tronqué peut réafficher le tutoriel de l'exercice.
  for (let step = 0; step < 10; step++) {
    if (!await pagePrincipale.locator('[role="dialog"].vn:visible').isVisible()) break;
    await continueCourse(pagePrincipale);
    if (step === 9) throw new Error('Tutoriel bloqué avant la lecture des consignes.');
  }
  const instructions = await readExerciseInstructions(pagePrincipale, report);
  return ['ÉNONCÉ COMPLET', instructions, '', 'CODE SOURCE COMPLET ACTUEL', '```go', code, '```',
    'Conserve les types, fonctions utilitaires et le protocole de visualisation fournis. Complète uniquement les parties demandées.',
    /viz\.EnqueueCost/.test(code + instructions)
      ? 'API YQuest : viz.EnqueueCost(x, y, coût) attend un float64 pour le troisième argument. Convertis les coûts entiers avec float64(coût).'
      : ''].filter(Boolean).join('\n');
}

async function readExerciseInstructions(page, report, { timeoutMs = CONFIG.timeoutMs } = {}) {
  const diagnostic = { success: false, expanded: false, selectedTab: false };
  if (report) report.steps.instructions = diagnostic;
  const deadline = performance.now() + timeoutMs;
  // wbDocsInstructions est le contenu projeté réel de l'exercice 1216.
  // Ne jamais remplacer l'énoncé par main, le cours ou la solution masquée.
  const selectors = ['[wbDocsInstructions]:visible', '[pgDocsInstructions]:visible', '.instructions:visible',
    'th-quest-panel .quest:visible', 'lg-quest-panel .quest:visible', 'ac-quest-panel .quest:visible',
    '.dev-session-consigne__content .markdown-content:visible'];
  do {
    checkCancellation();
    const expand = page.locator('.code-wb__docs-rail-expand:visible, .pg-wb__docs-rail-expand:visible, .left-panel .panel-toggle--expand:visible').first();
    if (await expand.isVisible()) {
      await expand.click({ timeout: CONFIG.timeoutMs });
      diagnostic.expanded = true;
      diagnostic.selectedTab = false;
    }
    if (!diagnostic.selectedTab) {
      // Le bouton de la barre repliée peut n'avoir qu'un title ; Playwright
      // l'utilise comme nom accessible, comme pour le bouton texte déplié.
      const tab = page.getByRole('button', { name: /^CONSIGNES?$/i }).filter({ visible: true }).first();
      if (!await page.locator('.dev-session-consigne__content .markdown-content:visible').count() && await tab.isVisible()) {
        await tab.click({ timeout: CONFIG.timeoutMs });
        diagnostic.selectedTab = true;
      }
    }
    const hasProjectedDocs = await page.locator('[wbDocsInstructions], [wbDocsCourse], [wbDocsSolution], [pgDocsInstructions], [pgDocsCourse], [pgDocsSolution]').count() > 0;
    // Conserver les anciennes interfaces, sans lire le cours quand le contenu
    // Consignes existe mais attend encore son affichage après le clic.
    const candidates = hasProjectedDocs ? selectors
      : [...selectors, '.code-wb__docs-body:visible',
        '.left-panel:has(button.tab.active:has-text("Consignes")) .tab-content .markdown-content:visible',
        '.sql-editor-wrap__panel:has(button.tab.active:has-text("Consignes")) .tab-content .markdown-content:visible',
        '.pg-docs:not([wbDocsCourse]):not([wbDocsSolution]):not([pgDocsCourse]):not([pgDocsSolution]):visible'];
    for (const selector of candidates) {
      const element = page.locator(selector).first();
      if (!await element.count()) continue;
      const text = (await element.innerText()).trim();
      if (!text) continue;
      Object.assign(diagnostic, { success: true, selector, characters: text.length });
      return text;
    }
    await wait(150);
  } while (performance.now() < deadline);
  diagnostic.pageUrl = page.url();
  diagnostic.panels = await page.locator('.code-wb__docs, .code-wb__docs-body, [wbDocsInstructions], [pgDocsInstructions], .instructions, th-quest-panel .quest, .left-panel .tab-content, .sql-editor-wrap__panel .tab-content, .dev-session-consigne__content')
    .evaluateAll(elements => elements.map(element => ({ tag: element.tagName, class: element.className,
      visible: Boolean(element.getClientRects().length), characters: (element.textContent || '').trim().length })))
    .catch(() => []);
  throw Object.assign(new Error('Énoncé complet introuvable dans le panneau Consignes après ouverture et attente de son contenu. Aucune requête envoyée.'),
    { code: 'YQUEST_INSTRUCTIONS_NOT_READY' });
}

// ============================================================
// 6. REQUÊTE UNIQUE À L'ASSISTANT
// ============================================================

function findCompleteAssistantJson(blocks, response, prompt, format) {
  const keys = format === 'git' ? ['actions', 'commands'] : [format === 'files' ? 'files' : 'answers'];
  for (const text of [...blocks].reverse().concat(response)) {
    const fenced = [...text.matchAll(/\x60\x60\x60(?:json)?\s*([\s\S]*?)\x60\x60\x60/gi)].map(match => match[1]);
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) fenced.push(text.slice(start, end + 1));
    for (const candidate of fenced.reverse()) {
      const json = candidate.trim();
      if (!json || prompt.includes(json)) continue;
      try {
        const parsed = JSON.parse(json);
        if (keys.some(key => Array.isArray(parsed?.[key]))) return json;
      } catch { /* The response may still be streaming. */ }
    }
  }
  return null;
}

function checkAssistantAutomationNotice(text) {
  if (/saisie automatique refusée|automatic (?:typing|input) (?:was )?(?:denied|blocked)/i.test(text)) {
    throw Object.assign(new Error('Comet refuse la saisie automatique sur YQuest. Reprenez l’exercice manuellement dans Comet.'),
      { code: 'ASSISTANT_AUTOMATION_REFUSED' });
  }
}

async function checkYQuestPageNotice(page) {
  const notices = page.locator?.('[role="alert"]:visible,[role="status"]:visible,[aria-live]:visible');
  const messages = await notices?.allTextContents?.();
  if (messages?.length) checkAssistantAutomationNotice(messages.join(' '));
}

async function requestAssistantSolution(pageAssistant, instructions, format = 'go') {
  checkCancellation();
  const input = pageAssistant
    .locator(CONFIG.assistantInputSelector.split(',').map(selector =>
      `${selector.trim()}:visible`).join(','))
    .first();

  await input.waitFor({
    state: 'visible',
    timeout: CONFIG.timeoutMs
  });

  const prompt = format === 'git' ? [
    'Résous cet exercice dans le simulateur Git de YQuest, qui possède un terminal ET un éditeur de fichiers.',
    'Retourne uniquement un bloc Markdown JSON : ' + JSON.stringify({ actions: [
      { type: 'edit', path: 'index.html', replacements: [{ oldText: 'texte exact présent', newText: 'texte corrigé' }] },
      { type: 'command', command: 'git add index.html' },
      { type: 'command', command: 'git commit -m "fix(site): update opening hours"' }
    ] }) + '.',
    'Propose seulement les actions encore nécessaires, dans leur ordre exact, en respectant le pas à pas.',
    'Pour changer un fichier, utilise edit : le programme ouvre son éditeur, applique les remplacements et clique Enregistrer AVANT la commande suivante.',
    'oldText doit être présent exactement une fois dans le fichier fourni. Préserve tout le reste, les accents et les retours à la ligne.',
    'Pour créer ou remplacer un fichier complet, edit peut avoir before (contenu actuel exact, vide pour un nouveau fichier) et content (contenu complet), sans replacements.',
    'Chaque action command contient une seule commande : git, ls, pwd, cat, help ou code. Aucun script système ni commande composée.',
    'Si la consigne demande de changer un fichier puis de faire un commit, les commandes seules sont insuffisantes : inclure edit avant git add puis git commit.',
    'Utilise les fichiers réels de l’exercice, pas les fichiers des exemples du cours.',
    'Les commits doivent suivre type(scope): description, en anglais, sauf consigne contraire explicite.',
    'Ne recommence pas les opérations déjà réussies. Aucun code Go ni explication.',
    'Si l’objectif est déjà atteint et qu’aucune action ne reste à faire, retourne {"actions":[]} : le programme demandera alors à YQuest de vérifier le résultat.',
    instructions
  ].join('\n') : format === 'files' ? [
    'Résous cet exercice dans son langage et dans les fichiers existants de YQuest.',
    'Retourne uniquement un bloc Markdown JSON {"files":[{"name":"nom exact fourni","content":"contenu complet"}]}.',
    'Inclus uniquement les fichiers à modifier, en conservant les noms exacts, les imports, les API et les parties déjà fonctionnelles.',
    'Chaque content contient le fichier entier, avec tous les retours à la ligne. Aucun fichier inventé, aucune explication, aucune commande système.',
    'Respecte les consignes, le cours et le code initial fournis. Corrige le diagnostic précédent si présent.',
    'Si tout est déjà correct, retourne {"files":[]} : seule la validation de YQuest confirmera la réussite.',
    instructions
  ].join('\n') : format === 'json' ? [
    'Résous le bloc de questions ci-dessous en utilisant le cours.',
    'Retourne uniquement un bloc Markdown JSON : {"answers":[{"index":0,"value":true}]}',
    'index est l’indice exact du contrôle fourni. Radio : seulement le choix vrai de chaque groupe.',
    'Checkbox : booléen pour chaque case. Select ou drag : valeur exacte d’une option. Texte/nombre : chaîne.',
    'Position : objet {"x":25,"y":75}, coordonnées entre 0 et 100 selon les axes fournis ; x augmente vers la droite, y vers le haut.',
    'Place toutes les marques et respecte minWords pour chaque justification textuelle.',
    'Ne fournis aucune action de navigation, aucun code ni explication.',
    instructions
  ].join('\n') : [
    'Résous cet exercice en Go.',
    'Retourne le code Go complet dans un unique bloc Markdown ```go.',
    'Conserve tous les retours à la ligne et une syntaxe Go valide.',
    'Aucune explication.',
    '',
    instructions
  ].join('\n');

  // État de l'interface avant envoi.
  const before = await pageAssistant
    .locator('body')
    .innerText();
  checkAssistantAutomationNotice(before);
  const previousBlocks = await pageAssistant.locator('pre code, pre').allTextContents();

  await input.focus();
  checkCancellation();
  await input.fill(prompt);
  checkCancellation();
  await input.press('Enter');

  // Attendre une réponse nouvelle et stable, avec une échéance bornée.
  const deadline = performance.now() + CONFIG.assistantTimeoutMs;
  let previousResponse = '';
  let structuredResponse;
  const structured = ['json', 'git', 'files'].includes(format);
  let stableSince = performance.now();
  await wait(CONFIG.assistantWaitMs);
  while (performance.now() < deadline) {
    const body = await pageAssistant.locator('body').innerText();
    checkAssistantAutomationNotice(body);
    const blocks = await pageAssistant.locator('pre code, pre').allTextContents();
    const changed = blocks.filter((text, index) => text !== previousBlocks[index]);
    let newText = body.startsWith(before) ? body.slice(before.length) : (body !== before ? body : '');
    // Perplexity peut remanier toute la conversation et afficher le code
    // comme du texte ordinaire. Exclure l'énoncé envoyé et son code initial.
    const promptIndex = newText.lastIndexOf(prompt);
    if (promptIndex !== -1) newText = newText.slice(promptIndex + prompt.length);
    structuredResponse = structured ? findCompleteAssistantJson(changed, newText, prompt, format) : null;
    const response = structuredResponse || changed.join('\n') || newText;
    if (response !== previousResponse) {
      previousResponse = response;
      stableSince = performance.now();
    }
    const generating = await pageAssistant.getByRole('button', {
      name: /stop generating|stop response|arrêter la génération|arrêter la réponse/i
    }).isVisible().catch(() => false);
    if (response && (!structured || structuredResponse) && !generating && performance.now() - stableSince >= 3000) break;
    await wait(500);
  }
  if (performance.now() >= deadline) {
    throw Object.assign(new Error(structured
      ? 'Perplexity n’a fourni aucun plan JSON complet dans le délai prévu.'
      : 'Délai dépassé en attendant la fin de la réponse Perplexity.'), { code: 'ASSISTANT_RESPONSE_TIMEOUT' });
  }

  // Recherche prioritaire dans les blocs HTML.
  const blocks = await pageAssistant
    .locator('pre code, pre')
    .allTextContents();

  const goBlock = blocks
    .filter((text, index) => text !== previousBlocks[index])
    .filter(text => text.includes('package main'))
    .at(-1);

  if (structured) return structuredResponse;

  if (goBlock) {
    return goBlock.trim();
  }

  // Recherche dans le texte visible.
  const after = await pageAssistant
    .locator('body')
    .innerText();

  // On recherche dans la partie nouvelle lorsque possible.
  const responseText = after.startsWith(before)
    ? after.slice(before.length)
    : previousResponse;

  // Cas d'un bloc Markdown.
  const markdown = [
    ...responseText.matchAll(
      /```(?:go|golang)?\s*\n([\s\S]*?)```/gi
    )
  ];

  if (markdown.length) {
    return markdown.at(-1)[1].trim();
  }

  // Cas du code Go affiché directement.
  const start = responseText.lastIndexOf('package main');

  if (start !== -1) {
    const candidate = responseText.slice(start);

    // Conserver toutes les fonctions du programme, pas une seule fonction.
    const end = candidate.lastIndexOf('}');
    if (end !== -1) return candidate.slice(0, end + 1).trim();
  }

  throw new Error(
    'Impossible d’extraire le code Go. ' +
    'Texte final visible : ' +
    responseText.slice(-1200)
  );
}

// ============================================================
// 7. RÉINITIALISATION DE MONACO
// ============================================================

async function resetEditor(pagePrincipale) {
  const codeTab = pagePrincipale.getByRole('button', { name: /^CODE$/i }).filter({ visible: true }).first();
  if (await codeTab.isVisible()) await codeTab.click();

  const editor = pagePrincipale
    .locator('textarea.input-textarea')
    .first();

  await editor.waitFor({
    state: 'visible',
    timeout: CONFIG.timeoutMs
  });

  await editor.click();
  await editor.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await editor.press('Backspace');

  // Vérification que le champ est bien vide.
  const content = await editor.inputValue();

  if (content !== '') {
    throw new Error(
      'Impossible de vider l’éditeur YQuest.'
    );
  }

  return {
    success: true,
    selector: 'textarea.input-textarea',
    editorType: 'Angular textarea',
    cleared: true
  };
}

function prepareGoSolution(solution) {
  // gofmt analyse la syntaxe sans exécuter le code reçu.
  const result = spawnSync(process.env.GOFMT_EXECUTABLE || 'gofmt', [], {
    input: solution, encoding: 'utf8', timeout: CONFIG.timeoutMs,
    windowsHide: true
  });
  if (result.error) throw new Error(`Contrôle Go indisponible : ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`Solution Go invalide, insertion annulée : ${result.stderr.trim()}`);
  }
  return result.stdout;
}

// ============================================================
// 8. INSERTION SÉQUENTIELLE AVEC JITTER
// ============================================================

async function insertAndMeasure(pagePrincipale, solution, { previousSource, selector = 'textarea.input-textarea', editorKind = 'textarea' } = {}) {
  const editor = editorAccess(pagePrincipale, editorKind, selector);

  await editor.waitFor({
    state: 'visible',
    timeout: CONFIG.timeoutMs
  });

  await checkYQuestPageNotice(pagePrincipale);
  await editor.focus();

  let prefix = '';
  let suffix = '';
  let replacement = solution;
  if (previousSource !== undefined) {
    if (await editor.inputValue() !== previousSource) {
      throw new Error('Le code a changé depuis son analyse. Correction annulée.');
    }
    // Comparer des caractères entiers pour préserver aussi les paires Unicode.
    const before = Array.from(previousSource);
    const after = Array.from(solution);
    let head = 0;
    let tail = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    while (tail < before.length - head && tail < after.length - head &&
      before[before.length - tail - 1] === after[after.length - tail - 1]) tail++;
    prefix = after.slice(0, head).join('');
    suffix = tail ? after.slice(-tail).join('') : '';
    replacement = after.slice(head, after.length - tail).join('');
  }

  const start = performance.now();

  let charactersInserted = 0;
  let lineBreaks = 0;
  let accumulatedDelayMs = 0;
  const editorCorrections = 0;

  // La saisie est strictement séquentielle.
  for (const character of replacement) {
    const charDelay = randomBetween(
      CONFIG.minCharDelayMs,
      CONFIG.maxCharDelayMs
    );

    await wait(charDelay);
    accumulatedDelayMs += charDelay;

    if (character === '\n') {
      lineBreaks++;

      const lineDelay = randomBetween(
        CONFIG.minLineDelayMs,
        CONFIG.maxLineDelayMs
      );

      await wait(lineDelay);
      accumulatedDelayMs += lineDelay;
    }

    // Construire la valeur attendue.
    const expected = prefix + replacement.slice(0, charactersInserted) + character + suffix;

    // Injecter exactement la valeur attendue
    // et déclencher les événements de saisie.
    await editor.fill(expected);

    // Contrôler immédiatement la valeur.
    const actual = await editor.inputValue();

    if (actual !== expected) {
      await checkYQuestPageNotice(pagePrincipale);
      throw new Error(`Divergence de l’éditeur au caractère ${charactersInserted + 1}. La saisie a été arrêtée. Reprenez dans Comet.`);
    }

    charactersInserted += character.length;
  }

  // Une correction peut uniquement supprimer des caractères.
  if (!replacement && previousSource !== undefined && previousSource !== solution) {
    await editor.fill(solution);
  }

  const actualContent = await editor.inputValue();
  const durationMs = performance.now() - start;

  return {
    success: actualContent === solution,
    durationMs: Number(durationMs.toFixed(3)),
    charactersInserted,
    lineBreaks,
    accumulatedDelayMs,
    editorCorrections,
    contentMatches: actualContent === solution,
    incremental: previousSource !== undefined,
    actualLength: actualContent.length,
    expectedLength: solution.length
  };
}

// ============================================================
// 9. CIBLAGE GÉOMÉTRIQUE ET VALIDATION
// ============================================================

function validationFailureDetails(text) {
  const lines = text.split(/\r?\n/);
  const details = [];
  for (let i = 0; i < lines.length; i++) {
    if (/Le compilateur Go refuse|Caractère inattendu|tests? échou|vérification.*en échec|ÉCHEC|erreur de compilation/i.test(lines[i])) {
      details.push(lines[i], lines[i + 1] || '');
    } else if (/^\s*\S+\.go:\d+(?::\d+)?:/.test(lines[i])) {
      details.push(lines[i]);
    }
  }
  return [...new Set(details.filter(Boolean))].join('\n').slice(0, 8000);
}

async function validateInterface(pagePrincipale, { kind = 'go', execute = true } = {}) {
  const previousCodeResult = kind === 'code' ? await pagePrincipale.evaluate(readCodeResult) : null;
  const beforeText = await pagePrincipale.locator('body').innerText();
  const progressPattern = /(\d+)\s*\/\s*\d+\s*FONCTIONS/i;
  const beforeProgress = beforeText.match(progressPattern)?.[1];
  const onboarding = kind === 'code' && await pagePrincipale.locator('lg-code-editor, ac-code-editor').count() > 0;
  const beforeStep = onboarding ? await pagePrincipale.locator('.crumb__progress').innerText() : null;
  const sqlWorkbench = kind === 'code' && await pagePrincipale.locator('app-pg-workbench, app-sql-workbench').count() > 0;
  if (sqlWorkbench && execute) {
    // Exécuter une seule fois le nouveau script, puis valider l'état de la base.
    // Une erreur réseau ou un délai ne rejoue jamais la requête SQL.
    const run = pagePrincipale.locator('.pg-wb__actions button, .sql-wb__actions button').filter({ hasText: /^\s*EXÉCUTER/i }).first();
    await run.waitFor({ state: 'visible', timeout: CONFIG.timeoutMs });
    const beforeExecution = await pagePrincipale.evaluate(readSQLExecutionState);
    await run.click({ timeout: CONFIG.timeoutMs });
    let sqlState, runningSeen=false, executed=false;
    const executionDeadline=performance.now()+CONFIG.transitionTimeoutMs;
    do {
      checkCancellation();
      sqlState=await pagePrincipale.evaluate(readSQLExecutionState);
      if(sqlState.busy)runningSeen=true;
      if(!sqlState.busy && (runningSeen || sqlState.note!==beforeExecution.note || sqlState.panel!==beforeExecution.panel)) {executed=true;break;}
      await wait(50);
    }while(performance.now()<executionDeadline);
    if(!executed)throw Object.assign(new Error('Fin d’exécution SQL non confirmée. La requête n’est pas rejouée.'),{code:'YQUEST_SQL_EXECUTION_UNCONFIRMED',codeResult:sqlState});
    checkCancellation();
    if (sqlState.error) throw Object.assign(new Error('Échec du script SQL : ' + sqlState.error),
      { code: 'YQUEST_VALIDATION_FAILED', details: sqlState.error + '\nLa base conserve les instructions déjà exécutées : corrige seulement ce qui reste nécessaire.' });
  }
  const button = kind === 'code' && await pagePrincipale.locator('app-exercise-preview').count() > 0
    ? pagePrincipale.getByRole('button', { name: /^RAFRAÎCHIR L.APERÇU$/i }).filter({ visible: true }).first()
    : onboarding ? pagePrincipale.locator('lg-code-editor .btn-submit:visible, ac-code-editor .btn-submit:visible').first()
    : sqlWorkbench ? pagePrincipale.getByRole('button', { name: /^VALIDER L.EXERCICE$/i }).filter({ visible: true }).first()
    : pagePrincipale.locator(CONFIG.verifySelector).first();

  await button.waitFor({
    state: 'visible',
    timeout: CONFIG.timeoutMs
  });
  const submission = /SOUMETTRE/i.test(await button.innerText());

  const offsetX = randomBetween(-CONFIG.mouseOffsetPx, CONFIG.mouseOffsetPx);
  const offsetY = randomBetween(-CONFIG.mouseOffsetPx, CONFIG.mouseOffsetPx);
  const start = performance.now();
  const { x, y } = await pointerClick(pagePrincipale, button, {
    offsetX, offsetY, steps: CONFIG.mouseSteps, timeout: CONFIG.timeoutMs,
    checkpoint: async () => checkCancellation()
  });

  if (kind === 'code') {
    const deadline = performance.now() + CONFIG.transitionTimeoutMs;
    const previousOutcome = classifyCodeResult(previousCodeResult);
    let freshResult = !previousOutcome;
    let snapshot;
    let result;
    do {
      checkCancellation();
      snapshot = await pagePrincipale.evaluate(readCodeResult);
      const currentOutcome = classifyCodeResult(snapshot);
      // Un texte de bouton ou une autre partie de la page peut changer pendant
      // que l'ancien succès reste affiché. Attendre un bilan nouveau, son
      // effacement ou un état de traitement explicitement observé.
      if (!currentOutcome || JSON.stringify(currentOutcome) !== JSON.stringify(previousOutcome)) freshResult = true;
      result = freshResult ? currentOutcome : null;
      if (onboarding && !result) {
        const currentStep = await pagePrincipale.locator('.crumb__progress').allTextContents();
        const completed = await pagePrincipale.locator('lg-completion-modal > *:visible, ac-completion-modal > *:visible').count();
        const finalScene = await pagePrincipale.locator('lg-novel:has(button:visible)').count() > 0 &&
          await pagePrincipale.locator('lg-code-editor .feedback--ok:visible').count() > 0;
        if (completed || finalScene || (currentStep.length === 1 && currentStep[0].trim() !== beforeStep.trim())) result = { accepted: true };
      }
      if (result) break;
      await wait(250);
    } while (performance.now() < deadline);
    if (!result) throw Object.assign(new Error('La soumission de code n’a pas produit de bilan reconnu. Consultez codeResult dans le rapport.'),
      { code: 'YQUEST_VALIDATION_UNCONFIRMED', codeResult: snapshot });
    if (!result.accepted) throw Object.assign(new Error('YQuest a refusé la solution : ' + result.details),
      { code: 'YQUEST_VALIDATION_FAILED', details: result.details });
    return { clicked: true, accepted: true, submission, x, y, offsetX, offsetY, steps: CONFIG.mouseSteps,
      durationMs: Number((performance.now() - start).toFixed(3)) };
  }

  // Un clic réussi ne signifie pas que YQuest accepte le programme.
  await wait(1000);
  await pagePrincipale.waitForFunction(({ previous, submission, kind }) => {
    if (kind === 'git') {
      return ['.gs-win', '.gs-banner--fail'].some(selector =>
        document.querySelector(selector)?.getClientRects().length);
    }
    const text = document.body.innerText;
    const progress = text.match(/(\d+)\s*\/\s*\d+\s*FONCTIONS/i)?.[1];
    if (submission) {
      return /STATUT\s*(VALIDÉ|TERMINÉ|RÉUSSI|COMPLÉTÉ)|Exercice (validé|réussi)|Tous les tests (sont )?réussis|ÉCHEC|tests? échou|erreur de compilation/i.test(text);
    }
    return (progress && progress !== previous) ||
      Array.from(document.querySelectorAll('th-completion-modal > *')).some(modal =>
        modal.getClientRects().length > 0) ||
      Array.from(document.querySelectorAll('button')).some(button =>
        /CHAPITRE SUIVANT/i.test(button.innerText) &&
        button.getClientRects().length > 0 && !button.disabled) ||
      /Le compilateur Go refuse|Caractère inattendu|tests? échou/i.test(text);
  }, { previous: beforeProgress, submission, kind }, { timeout: CONFIG.transitionTimeoutMs, polling: 250 });
  const resultText = await pagePrincipale.locator('body').innerText();
  if (kind === 'git' && !await pagePrincipale.locator('.gs-win:visible').count()) {
    const details = await pagePrincipale.locator('.gs-banner--fail:visible').innerText();
    throw Object.assign(new Error(`YQuest a refusé les commandes Git : ${details}`),
      { code: 'YQUEST_VALIDATION_FAILED', details });
  }
  const failedChecks = await pagePrincipale.locator('.pf-check--failed:visible').allTextContents();
  const failure = [...new Set([validationFailureDetails(resultText), ...failedChecks.map(text => text.trim())]
    .filter(Boolean))].join('\n').slice(0, 8000);
  const submissionAccepted = submission && /STATUT\s*(VALIDÉ|TERMINÉ|RÉUSSI|COMPLÉTÉ)|Exercice (validé|réussi)/i.test(resultText);
  if (failure && !submissionAccepted) {
    throw Object.assign(new Error(`YQuest a refusé la solution : ${failure}`), {
      code: 'YQUEST_VALIDATION_FAILED', details: failure
    });
  }

  return {
    clicked: true,
    accepted: true,
    submission,
    x,
    y,
    offsetX,
    offsetY,
    steps: CONFIG.mouseSteps,
    durationMs: Number(
      (performance.now() - start).toFixed(3)
    )
  };
}

async function validateWithCorrections(pagePrincipale, pageAssistant, instructions, solution, report) {
  let currentSolution = solution;
  for (let attempt = 0; ; attempt++) {
    try {
      const validation = await validateInterface(pagePrincipale);
      if (report.steps.corrections?.length) report.steps.corrections.at(-1).accepted = true;
      return validation;
    } catch (error) {
      // Les problèmes de connexion, de navigation ou de saisie ne sont pas des refus de code.
      if (error.code !== 'YQUEST_VALIDATION_FAILED') throw error;
      report.steps.validation = { clicked: true, accepted: false, details: error.details };
      if (report.steps.corrections?.length) report.steps.corrections.at(-1).accepted = false;
      if (attempt >= CONFIG.maxCodeCorrections) throw error;

      const editor = pagePrincipale.locator('textarea.input-textarea').first();
      if (await editor.inputValue() !== currentSolution) {
        throw new Error('Le code a changé après soumission. Correction annulée.');
      }
      mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });
      const backup = path.join(DATA_DIR, 'backups', `rejected-${Date.now()}-${attempt + 1}.json`);
      writeFileSync(backup, JSON.stringify({ source: currentSolution, error: error.details }, null, 2) + '\n');
      const correction = { number: attempt + 1, details: error.details, backup };
      (report.steps.corrections ||= []).push(correction);
      console.error(`YQuest a refusé le code. Correction ${attempt + 1}/${CONFIG.maxCodeCorrections}…`);
      const prompt = [instructions, '', 'CORRECTION APRÈS REFUS DE YQUEST',
        'Voici le code effectivement soumis et le diagnostic du compilateur ou des tests.',
        'Corrige la cause signalée. Conserve les parties qui fonctionnent et retourne le code Go complet.',
        'Pour viz.EnqueueCost, le coût doit être un float64 : convertir un coût entier avec float64(coût).',
        'DIAGNOSTIC EXACT', error.details, 'CODE REFUSÉ', '```go', currentSolution, '```'].join('\n');
      const corrected = prepareGoSolution(await requestAssistantSolution(pageAssistant, prompt));
      if (corrected === currentSolution) throw new Error('La correction proposée est identique au code refusé.');
      correction.insertion = await insertAndMeasure(pagePrincipale, corrected, { previousSource: currentSolution });
      if (!correction.insertion.contentMatches) throw new Error('Correction incorrectement insérée. Validation annulée.');
      currentSolution = corrected;
    }
  }
}

// ============================================================
// 10. PASSAGE TUTO
// ============================================================

async function continueToNextExercise(pagePrincipale) {
  const tutorialText = pagePrincipale
    .getByText('CLIQUER POUR COMMENCER', {
      exact: false
    })
    .filter({ visible: true }).first();

  // Détection immédiate, sans attendre 15 secondes.
  const visible = await tutorialText.isVisible()
    .catch(() => false);

  if (!visible) {
    return {
      detected: false,
      clicked: false
    };
  }

  // Le tutoriel est présent.

  await tutorialText.click({
    force: false,
    timeout: CONFIG.timeoutMs
  });

  return {
    detected: true,
    clicked: true,
    action: 'continue_tutorial'
  };
}

// ============================================================
// 11. EXÉCUTION STRICTEMENT LINÉAIRE
// ============================================================

async function continueToNextChapter(pagePrincipale, waitMs = 0) {
  const button = pagePrincipale.getByRole('button', {
    name: /^CHAPITRE SUIVANT$/i
  }).filter({ visible: true }).first();

  if (waitMs > 0) {
    await button.waitFor({ state: 'visible', timeout: waitMs })
      .catch(error => { if (error.name !== 'TimeoutError') throw error; });
  }
  const detected = await button.isVisible();
  if (!detected) return { detected: false, clicked: false };
  if (!await button.isEnabled()) {
    return { detected: true, clicked: false, reason: 'disabled' };
  }
  await button.click({ force: false, timeout: CONFIG.timeoutMs });
  return { detected: true, clicked: true, action: 'next_chapter' };
}

async function dismissChapterIntroduction(pagePrincipale, waitMs = 0) {
  const novel = pagePrincipale.locator('th-novel:has(button:visible), lg-novel:has(button:visible)').first();
  if (waitMs > 0) {
    await novel.waitFor({ state: 'visible', timeout: waitMs })
      .catch(error => { if (error.name !== 'TimeoutError') throw error; });
  }
  if (!await novel.isVisible()) return { detected: false, skipped: false };

  // Le bouton appartient uniquement au dialogue qui bloque l'éditeur.
  const skip = novel.getByRole('button', { name: /^PASSER$/i });
  await skip.click({ force: false, timeout: CONFIG.timeoutMs });
  await novel.waitFor({ state: 'hidden', timeout: CONFIG.timeoutMs });
  return { detected: true, skipped: true, action: 'skip_chapter_introduction' };
}

async function isChapterComplete(pagePrincipale) {
  return pagePrincipale.locator('th-completion-modal > *').first().isVisible();
}

async function dismissProgressNotification(pagePrincipale) {
  // Le gain de niveau peut recouvrir le bilan du module : traiter la couche du dessus.
  for (const [selector, action] of [
    ['.rank-promo__card:visible', 'dismiss_level_up'],
    ['.dlg-dialog.mc:visible', 'dismiss_module_completion']
  ]) {
    const dialog = pagePrincipale.locator(selector).first();
    if (!await dialog.isVisible()) continue;
    const button = dialog.getByRole('button', { name: /^CONTINUER$/i });
    await button.click({ force: false, timeout: CONFIG.timeoutMs });
    // Ces notifications se ferment sur place, sans navigation vers une autre URL.
    await dialog.waitFor({ state: 'hidden', timeout: CONFIG.timeoutMs });
    return { detected: true, clicked: true, action };
  }
  return { detected: false, clicked: false };
}

async function clickCourseNavigation(pagePrincipale, button) {
  const previousUrl = pagePrincipale.url();
  await button.click({ timeout: CONFIG.timeoutMs });
  await pagePrincipale.waitForURL(url => url.href !== previousUrl, { timeout: CONFIG.timeoutMs });
  // YQuest conserve parfois l'état/code de l'exercice précédent dans le
  // composant réutilisé. Recharger la nouvelle route réinitialise cet état.
  await pagePrincipale.reload({ waitUntil: 'domcontentloaded', timeout: CONFIG.timeoutMs });
  await waitForNextState(pagePrincipale);
}

async function continueCourse(pagePrincipale) {
  const notification = await dismissProgressNotification(pagePrincipale);
  if (notification.clicked) return notification;

  // Les tutoriels SQL et TypeScript changent d'étape sur la même URL.
  const onboardingCompletion = pagePrincipale.locator('lg-completion-modal > *:visible, ac-completion-modal > *:visible').first();
  if (await onboardingCompletion.isVisible()) {
    const next = onboardingCompletion.getByRole('button', { name: /^(CHAPITRE SUIVANT|MEUBLE SUIVANT|RETOUR AU PARCOURS|CONTINUER)$/i }).first();
    if (await next.isVisible() && await next.isEnabled()) {
      if(/^RETOUR AU PARCOURS$/i.test((await next.innerText()).trim()))await clickCourseNavigation(pagePrincipale,next);
      else {
        await next.click({ timeout: CONFIG.timeoutMs });
        await onboardingCompletion.waitFor({ state: 'hidden', timeout: CONFIG.timeoutMs });
      }
      return { clicked: true, action: 'next_onboarding_section' };
    }
    throw Object.assign(new Error('Bilan du tutoriel affiché sans bouton de suite reconnu.'), { code: 'YQUEST_INTERACTION_UNSUPPORTED' });
  }

  const gitWin = pagePrincipale.locator('.gs-win:visible').first();
  if (await gitWin.isVisible()) {
    const next = gitWin.getByRole('button', { name: /EXERCICE SUIVANT|RETOUR AU PARCOURS/i }).first();
    if (await next.isVisible() && await next.isEnabled()) {
      await clickCourseNavigation(pagePrincipale, next);
      return { clicked: true, action: 'next_git_exercise' };
    }
    throw new Error('Exercice Git validé, mais aucun bouton de suite accessible dans son bilan.');
  }

  // Ce dialogue d'accueil appartient aux exercices du parcours.
  const welcome = pagePrincipale.locator('[role="dialog"].vn:visible').first();
  if (await welcome.isVisible()) {
    const next = welcome.getByRole('button', { name: /^(SUIVANT|COMMENCER(?: L.EXERCICE| LA LEÇON)?|C.EST PARTI.*|TERMINER)$/i }).first();
    await next.click({ timeout: CONFIG.timeoutMs });
    await wait(300);
    return { clicked: true, action: 'welcome_next' };
  }

  const following = pagePrincipale.getByRole('button', { name: /^PASSER À L.EXERCICE SUIVANT/i })
    .filter({ visible: true }).first();
  if (await following.isVisible() && await following.isEnabled()) {
    await clickCourseNavigation(pagePrincipale, following);
    return { clicked: true, action: 'next_exercise' };
  }

  const completion = await isChapterComplete(pagePrincipale);
  const body = await pagePrincipale.locator('body').innerText();
  const lastQuizScore = body.match(/DERNIER SCORE\s*(\d+)\s*\/\s*(\d+)/i);
  if (lastQuizScore && lastQuizScore[1] !== lastQuizScore[2]) {
    throw new Error(`Quiz déjà soumis : ${lastQuizScore[1]}/${lastQuizScore[2]}, correction nécessaire.`);
  }
  const exerciseAccepted = Boolean(lastQuizScore) || /STATUT\s*(VALIDÉ|TERMINÉ|RÉUSSI|COMPLÉTÉ)|Exercice (validé|réussi)|RÉSULTATS DU QUIZ|VOTRE SCORE|Tu obtiens \d+ sur \d+/i.test(body);
  if (completion || exerciseAccepted) {
    const back = pagePrincipale.getByRole('button', { name: /^RETOUR AU PARCOURS$/i })
      .filter({ visible: true }).first();
    if (await back.isVisible() && await back.isEnabled()) {
      await clickCourseNavigation(pagePrincipale, back);
      await pagePrincipale.getByText('MODULES DU PARCOURS', { exact: false }).waitFor({
        state: 'visible', timeout: CONFIG.timeoutMs
      });
      return { clicked: true, action: 'return_to_course', chapterCompleted: completion };
    }
  }

  if (/MODULES DU PARCOURS/i.test(body)) {
    const first = pagePrincipale.locator('button.ed-next-cta').filter({ hasText: /^\s*COMMENCER\s*$/i }).first();
    if (await first.isVisible() && await first.isEnabled()) {
      await clickCourseNavigation(pagePrincipale, first);
      return { clicked: true, action: 'start_course' };
    }
  }

  const resume = pagePrincipale.getByRole('button', { name: /^CONTINUER$/i })
    .filter({ visible: true }).first();
  if (await resume.isVisible() && await resume.isEnabled()) {
    await clickCourseNavigation(pagePrincipale, resume);
    return { clicked: true, action: 'resume_course' };
  }
  const start = pagePrincipale.getByRole('button', { name: /^COMMENCER (L.EXERCICE|LA LEÇON|LE QUIZ)$/i })
    .filter({ visible: true }).first();
  if (await start.isVisible() && await start.isEnabled()) {
    await start.click({ timeout: CONFIG.timeoutMs });
    return { clicked: true, action: 'start_exercise' };
  }
  if (/MODULES DU PARCOURS/i.test(body)) {
    if (/MA PROGRESSION\s*100\s*%/i.test(body)) {
      return { clicked: false, courseCompleted: true };
    }
    throw new Error('Parcours affiché sans bouton COMMENCER ou CONTINUER disponible.');
  }
  return { clicked: false };
}

function parseQuestionAnswers(response, controls) {
  const json = response.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ||
    response.slice(response.indexOf('{'), response.lastIndexOf('}') + 1);
  const plan = JSON.parse(json);
  if (!Array.isArray(plan.answers) || !plan.answers.length) throw new Error('Réponses QCM vides.');
  const seen = new Set();
  for (const answer of plan.answers) {
    const control = controls.find(control => control.index === answer.index);
    if (!control || seen.has(answer.index)) throw new Error('Indice QCM invalide ou dupliqué.');
    seen.add(answer.index);
    if (['radio', 'checkbox'].includes(control.type)) {
      if (typeof answer.value !== 'boolean' || (control.type === 'radio' && !answer.value)) {
        throw new Error('Choix QCM invalide.');
      }
    } else if (control.type === 'position') {
      if (!answer.value || typeof answer.value !== 'object' || Array.isArray(answer.value) ||
        !['x', 'y'].every(axis => typeof answer.value[axis] === 'number' &&
          Number.isFinite(answer.value[axis]) && answer.value[axis] >= 0 && answer.value[axis] <= 100)) {
        throw new Error('Position de marque invalide : x et y doivent être des nombres entre 0 et 100.');
      }
    } else if (typeof answer.value !== 'string') throw new Error('Valeur QCM non textuelle.');
    if (control.minWords && answer.value.trim().split(/\s+/).filter(Boolean).length < control.minWords) {
      throw new Error(`Justification trop courte : ${control.minWords} mots minimum pour le contrôle ${control.index}.`);
    }
    if (['select', 'drag'].includes(control.type) && !control.options.some(option => option.value === answer.value && !option.disabled)) {
      throw new Error('Option QCM inconnue.');
    }
  }
  const groups = new Set(controls.filter(c => c.type === 'radio').map(c => c.name));
  for (const group of groups) {
    if (plan.answers.filter(a => controls.find(c => c.index === a.index)?.type === 'radio' &&
      controls.find(c => c.index === a.index)?.name === group).length !== 1) {
      throw new Error('Chaque groupe QCM doit avoir exactement une réponse.');
    }
  }
  if (controls.some(c => c.type !== 'radio' && !seen.has(c.index))) {
    throw new Error('Réponses QCM incomplètes.');
  }
  return plan.answers;
}

async function requestQuestionAnswers(pageAssistant, instructions, controls, diagnostics = {}) {
  diagnostics.attempts = [];
  diagnostics.success = false;
  let prompt = instructions;
  for (let attempt = 0; attempt <= CONFIG.maxQuestionCorrections; attempt++) {
    checkCancellation();
    // Les erreurs de connexion ne sont pas des erreurs de format du QCM.
    const response = await requestAssistantSolution(pageAssistant, prompt, 'json');
    checkCancellation();
    try {
      const answers = parseQuestionAnswers(response, controls);
      diagnostics.attempts.push({ number: attempt + 1, success: true });
      diagnostics.success = true;
      return answers;
    } catch (error) {
      diagnostics.attempts.push({ number: attempt + 1, success: false, error: error.message });
      if (attempt === CONFIG.maxQuestionCorrections) {
        throw Object.assign(new Error(`Réponses QCM invalides après ${attempt + 1} tentatives : ${error.message}`),
          { code: 'QCM_INVALID_ANSWERS', cause: error });
      }
      console.error(`Réponse QCM invalide (${error.message}). Nouvelle tentative ${attempt + 2}/${CONFIG.maxQuestionCorrections + 1}…`);
      prompt = `${instructions}\n\nCorrige la réponse précédente, refusée avant toute saisie dans YQuest.\n` +
        `Erreur exacte : ${error.message}\nRéponse refusée : ${response}\n` +
        'Retourne de nouveau le JSON complet pour tous les contrôles, avec leurs indices exacts. ' +
        'Radio : un seul choix par groupe, value doit être le booléen true, sans choix false. ' +
        'Checkbox : true ou false pour chaque case, sans guillemets. ' +
        'Respecte les options, les positions et les longueurs demandées.';
      await wait(500);
    }
  }
}

async function placeLessonMark(pagePrincipale, block, control, position) {
  const map = block.locator('.lv-posmap').nth(control.mapIndex);
  const canvas = map.locator('.lv-posmap__canvas');
  const chip = map.locator('.lv-posmap__mark-chip').nth(control.markIndex);
  await scrollTarget(chip, CONFIG.timeoutMs);
  const start = await chip.boundingBox();
  if (!start) throw new Error(`Marque inaccessible : ${control.label}`);
  await pagePrincipale.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await pagePrincipale.mouse.down();
  try {
    // La carte peut être plus haute que la fenêtre. Déplacer la vue pendant le
    // glissement, puis recalculer les coordonnées de la cible après défilement.
    await scrollTarget(canvas, CONFIG.timeoutMs);
    await canvas.evaluate((element, target) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const root = parent === document.scrollingElement;
        if (!root && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) continue;
        const rect = element.getBoundingClientRect();
        const bounds = root ? { top: 0, bottom: innerHeight } : parent.getBoundingClientRect();
        parent.scrollTop += rect.top + rect.height * (1 - target.y / 100) -
          (Math.max(0, bounds.top) + Math.min(innerHeight, bounds.bottom)) / 2;
      }
    }, position);
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Carte de positionnement inaccessible.');
    await pagePrincipale.mouse.move(box.x + box.width * position.x / 100,
      box.y + box.height * (1 - position.y / 100), { steps: CONFIG.mouseSteps });
  } finally {
    await pagePrincipale.mouse.up();
  }
  const placed = canvas.locator('.lv-posmap__placed').filter({
    has: pagePrincipale.getByText(control.label, { exact: true })
  });
  await placed.waitFor({ state: 'visible', timeout: CONFIG.timeoutMs });
  const actual = await placed.evaluate(group => {
    const circle = group.querySelector('circle');
    const image = group.querySelector('image');
    if (circle) return { x: Number(circle.getAttribute('cx')), y: 100 - Number(circle.getAttribute('cy')) };
    if (image) return { x: Number(image.getAttribute('x')) + 4, y: 100 - Number(image.getAttribute('y')) - 4 };
    return null;
  });
  if (!actual || Math.abs(actual.x - position.x) > 0.3 || Math.abs(actual.y - position.y) > 0.3) {
    throw new Error(`Position non confirmée pour ${control.label}.`);
  }
}

async function solveLessonBlock(pagePrincipale, pageAssistant, report = { steps: {} }) {
  const block = pagePrincipale.locator('.lv-block:not(.lv-block--correct):not(.lv-block--gated)').first();
  await block.waitFor({ state: 'visible', timeout: CONFIG.timeoutMs });
  const head = block.locator('.lv-block__head');
  if (await head.getAttribute('aria-expanded') === 'false') await head.click();
  const id = await block.getAttribute('id');
  const title = await block.locator('.lv-block__title').innerText();
  const controls = await block.locator('input:not([type="hidden"]), select, textarea').evaluateAll(elements =>
    elements.map((element, index) => ({
      index, type: element.tagName === 'SELECT' ? 'select' : element.type,
      name: element.name, label: Array.from(element.labels || []).map(label => label.innerText).join(' '),
      row: element.closest('tr')?.innerText || '', placeholder: element.placeholder,
      disabled: element.disabled, visible: element.getClientRects().length > 0,
      minWords: Number(element.closest('label')?.innerText.match(/min\.\s*(\d+)\s*mots/i)?.[1] || 0),
      options: element.options ? Array.from(element.options).map(option => ({
        value: option.value, text: option.text, disabled: option.disabled
      })) : undefined
    })).filter(control => !control.disabled && control.visible));
  const cards = await block.locator('.lv-dragcards__card').allTextContents();
  const zones = (await block.locator('.lv-dragcards__zone-label').allTextContents()).map(text => text.trim());
  let nextIndex = controls.reduce((next, control) => Math.max(next, control.index + 1), 0);
  for (const label of cards) {
    controls.push({ index: nextIndex++, type: 'drag', label: label.trim(),
      options: zones.map(value => ({ value, text: value, disabled: false })) });
  }
  const maps = await block.locator('.lv-posmap').evaluateAll(elements => elements.map(map => ({
    labels: Array.from(map.querySelectorAll('.lv-posmap__mark-chip')).map(chip =>
      chip.querySelector('span')?.textContent.trim() || chip.textContent.trim()),
    axes: {
      x: { label: map.querySelector('.lv-posmap__axis-x-label')?.textContent.trim(),
        low: map.querySelector('.lv-posmap__axis-x > span:first-child')?.textContent.trim(),
        high: map.querySelector('.lv-posmap__axis-x > span:last-child')?.textContent.trim() },
      y: { label: map.querySelector('.lv-posmap__axis-y-label')?.textContent.trim(),
        low: map.querySelector('.lv-posmap__axis-y-tip--low')?.textContent.trim(),
        high: map.querySelector('.lv-posmap__axis-y-tip--high')?.textContent.trim() }
    }
  })));
  maps.forEach((map, mapIndex) => map.labels.forEach((label, markIndex) => {
    controls.push({ index: nextIndex++, type: 'position', label, mapIndex, markIndex, axes: map.axes });
  }));
  if (!controls.length) throw new Error(`Type de bloc non pris en charge : ${title}`);
  const course = (await pagePrincipale.locator('body').innerText()).split('SOMMAIRE')[0];
  const answers = await requestQuestionAnswers(pageAssistant,
    JSON.stringify({ course, question: await block.innerText(), controls }), controls, report.steps.lessonAnswers = {});
  // Le plan complet est contrôlé avant le premier changement dans la page.
  for (const answer of answers) {
    const control = controls.find(control => control.index === answer.index);
    if (control.type === 'position') {
      await placeLessonMark(pagePrincipale, block, control, answer.value);
      continue;
    }
    if (control.type === 'drag') {
      const card = block.getByText(control.label, { exact: true });
      const zone = block.locator('.lv-dragcards__zone').nth(zones.indexOf(answer.value));
      await card.dragTo(zone, { timeout: CONFIG.timeoutMs });
      if (!await zone.getByText(control.label, { exact: true }).count()) {
        throw new Error(`Carte non déplacée : ${control.label}`);
      }
      continue;
    }
    const input = block.locator('input:not([type="hidden"]), select, textarea').nth(answer.index);
    if (control.type === 'radio' || control.type === 'checkbox') await input.setChecked(answer.value);
    else if (control.type === 'select') await input.selectOption(answer.value);
    else await input.fill(answer.value);
    await wait(randomBetween(CONFIG.minCharDelayMs, CONFIG.maxCharDelayMs));
  }
  const submit = block.getByRole('button', { name: /^VALIDER$/i });
  if (!await submit.isEnabled()) {
    throw new Error(`Validation indisponible pour « ${title} » après les réponses : une interaction requise reste incomplète.`);
  }
  await submit.click({ timeout: CONFIG.timeoutMs });
  await pagePrincipale.waitForFunction(id => {
    const block = document.getElementById(id);
    return block?.classList.contains('lv-block--correct') || block?.classList.contains('lv-block--incorrect');
  }, id, { timeout: CONFIG.transitionTimeoutMs });
  if (!await pagePrincipale.locator(`[id="${id}"].lv-block--correct`).count()) {
    throw new Error(`Bloc refusé par YQuest : ${title}. ${await block.innerText()}`);
  }
  return { success: true, id, title, answers: answers.length };
}

async function navigateQuizQuestion(pagePrincipale, question, total) {
  await pagePrincipale.locator('.qz-step').nth(question).click();
  // Le clic précède parfois le rendu Angular : attendre le panneau demandé
  // avant de lire ses réponses ou de modifier sa sélection.
  await pagePrincipale.waitForFunction(({ question, total }) => {
    const step = document.querySelectorAll('.qz-step')[question];
    const panel = document.querySelector('.qz-card');
    return step?.getAttribute('aria-current') === 'step' &&
      panel?.getAttribute('aria-label') === `Question ${question + 1} sur ${total}` &&
      Boolean(panel.querySelector('.qz-question')?.textContent.trim()) &&
      panel.querySelectorAll('.qz-choice').length > 0;
  }, { question, total }, { timeout: CONFIG.timeoutMs });
}

async function readQuizResult(pagePrincipale) {
  // Le mot « résultats » peut faire partie d'un choix : seul le panneau final
  // confirme que la soumission est terminée.
  const panel = pagePrincipale.locator('.qz-result');
  await panel.waitFor({ state: 'visible', timeout: CONFIG.transitionTimeoutMs });
  const result = await panel.innerText();
  const score = result.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (!score || Number(score[1].replace(',', '.')) !== 100) {
    throw new Error(`Quiz soumis, résultat à contrôler : ${result.slice(-2200)}`);
  }
  return { success: true, scorePercent: 100 };
}

async function solveQuiz(pagePrincipale, pageAssistant, report = { steps: {} }) {
  const steps = pagePrincipale.locator('.qz-step');
  const total = await steps.count();
  if (!total) throw new Error('Quiz sans questions accessibles.');
  const questions = [];
  const controls = [];
  // Lire les questions par la navigation visible, dans l'ordre.
  for (let question = 0; question < total; question++) {
    await navigateQuizQuestion(pagePrincipale, question, total);
    const choices = await pagePrincipale.locator('.qz-choice').evaluateAll(elements =>
      elements.map((element, choice) => ({ choice,
        type: element.getAttribute('role') === 'radio' ? 'radio' : 'checkbox',
        label: element.innerText.trim()
      })));
    for (const choice of choices) controls.push({ ...choice, index: controls.length, question, name: `question-${question}` });
    questions.push({ question, text: await pagePrincipale.locator('.qz-question').innerText() });
  }
  const answers = await requestQuestionAnswers(pageAssistant, JSON.stringify({ questions, controls }), controls,
    report.steps.quizAnswers = {});
  for (let question = 0; question < total; question++) {
    await navigateQuizQuestion(pagePrincipale, question, total);
    for (const answer of answers.filter(answer => controls[answer.index].question === question)) {
      const choice = pagePrincipale.locator('.qz-choice').nth(controls[answer.index].choice);
      const selected = await choice.getAttribute('aria-checked') === 'true';
      if (selected !== answer.value) {
        await choice.click();
        await pagePrincipale.waitForFunction(({ question, choice, value }) =>
          document.querySelectorAll('.qz-step')[question]?.getAttribute('aria-current') === 'step' &&
          document.querySelectorAll('.qz-choice')[choice]?.getAttribute('aria-checked') === String(value),
        { question, choice: controls[answer.index].choice, value: answer.value }, { timeout: CONFIG.timeoutMs });
      }
      if ((await choice.getAttribute('aria-checked') === 'true') !== answer.value) {
        throw new Error(`Sélection du quiz incorrecte, question ${question + 1}.`);
      }
    }
  }
  await pagePrincipale.getByRole('button', { name: /^ENVOYER MES RÉPONSES$/i }).click();
  return { ...await readQuizResult(pagePrincipale), questions: total };
}

async function readPageState(pagePrincipale) {
  return pagePrincipale.evaluate(() => ({
    url: location.href, title: document.title,
    text: document.body.innerText.slice(0, 6000),
    buttons: Array.from(document.querySelectorAll('button')).filter(button => button.getClientRects().length)
      .map(button => ({ text: button.innerText.trim(), disabled: button.disabled })),
    controls: Array.from(document.querySelectorAll('input,textarea,select')).filter(input => input.getClientRects().length)
      .map(input => ({ tag: input.tagName, type: input.type, class: input.className, disabled: input.disabled, readOnly: input.readOnly }))
  }));
}

async function waitForNextState(pagePrincipale) {
  try {
    await pagePrincipale.waitForFunction(() => {
    const visible = element => element && element.getClientRects().length > 0;
    // Les hôtes Angular utilisent display: contents et n'ont pas de rectangle.
    if (Array.from(document.querySelectorAll('th-completion-modal > *, th-novel > *, lg-novel > *, lg-completion-modal > *, ac-completion-modal > *'))
      .some(visible)) return true;
    if (visible(document.querySelector('[role="dialog"].vn'))) return true;
    if (visible(document.querySelector('.rank-promo__card')) ||
      visible(document.querySelector('.dlg-dialog.mc'))) return true;
    if (visible(document.querySelector('.gs-win'))) return true;
    if (visible(document.querySelector('.qz-choice')) || visible(document.querySelector('.qz-result')) ||
      /RÉSULTATS DU QUIZ|VOTRE SCORE|DERNIER SCORE/i.test(document.body.innerText)) return true;
    if (/^(COMPLÉTÉ|VALIDÉ|TERMINÉ|RÉUSSI)$/i.test(
      document.querySelector('.ex-status')?.innerText.trim() || '')) return true;
    if (/MODULES DU PARCOURS/i.test(document.body.innerText)) return true;
    if (document.querySelector('app-mini-game-player,app-project-detail,lg-code-editor,ac-code-editor,app-pg-workbench,app-sql-workbench,app-exercise-preview')) return true;
    if (/No module named ['"]/i.test(document.querySelector('vt-dev-session-container .student-error')?.textContent||'')) return true;
    if (visible(document.querySelector('.lv-block:not(.lv-block--correct):not(.lv-block--gated)'))) return true;
    const buttons = Array.from(document.querySelectorAll('button'));
    if (buttons.some(button => visible(button) && !button.disabled &&
      /^(CONTINUER|COMMENCER L.EXERCICE|COMMENCER LA LEÇON|COMMENCER LE QUIZ|ENTRER DANS LE DOJO|CHAPITRE SUIVANT|PASSER À L.EXERCICE SUIVANT.*)$/i.test(button.innerText.trim()))) return true;
    if (Array.from(document.querySelectorAll('*')).some(element =>
      element.children.length === 0 && visible(element) &&
      /CLIQUER POUR COMMENCER/i.test(element.textContent))) return true;
    const editor = document.querySelector('textarea.input-textarea');
    const terminal = document.querySelector('app-git-terminal input.gt__input');
    const verify = buttons.find(button =>
      /VÉRIFIER|SOUMETTRE/i.test(button.innerText) && visible(button) && !button.disabled);
    return Boolean(verify) && ((visible(editor) && !editor.readOnly && !editor.disabled) ||
      (visible(terminal) && !terminal.readOnly && !terminal.disabled));
    }, undefined, { timeout: CONFIG.transitionTimeoutMs, polling: 250 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    checkCancellation();
    const pageState = await readPageState(pagePrincipale);
    throw Object.assign(new Error(`Page YQuest non reconnue ou encore bloquée : ${pageState.url}. ` +
      'Consultez pageState dans le rapport pour les contrôles et le texte détectés.'),
    { code: 'YQUEST_PAGE_NOT_READY', pageState, cause: error });
  }
}

async function isGitExercise(pagePrincipale) {
  return await pagePrincipale.locator('app-git-terminal input.gt__input').count() > 0;
}

async function activityNeedsManualAction(page) {
  if (await page.locator('app-mini-game-player, app-project-detail').count() > 0) return true;
  return await page.locator('app-onboarding-launcher').count() > 0 &&
    await page.locator('th-quest-panel, lg-quest-panel, ac-quest-panel').count() === 0;
}

function parseGitCommands(response) {
  const json = response.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ||
    response.slice(response.indexOf('{'), response.lastIndexOf('}') + 1);
  const plan = JSON.parse(json);
  if (!Array.isArray(plan?.commands) || !plan.commands.length || plan.commands.length > 30 ||
    plan.commands.some(command => typeof command !== 'string' || command.length > 2000 ||
      !/^(?:git|ls|pwd|cat|help|code)(?:\s|$)/.test(command.trim()) || /[\r\n\0;`]|&&|\|\||\$\(/.test(command))) {
    throw new Error('Plan Git invalide : une commande du terminal simulé par entrée, 30 commandes maximum.');
  }
  return plan.commands.map(command => command.trim());
}

function parseGitPlan(response) {
  const json = response.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ||
    response.slice(response.indexOf('{'), response.lastIndexOf('}') + 1);
  const plan = JSON.parse(json);
  // Compatibilité avec les plans de commandes déjà utilisés par le projet.
  if (!Object.hasOwn(plan || {}, 'actions')) {
    if (Array.isArray(plan?.commands) && plan.commands.length === 0) return [];
    return parseGitCommands(response).map(command => ({ type: 'command', command }));
  }
  const invalid = () => Object.assign(new Error('Plan Git invalide : actions command ou edit attendues, avec un chemin relatif et un remplacement exact.'),
    { code: 'GIT_EDIT_INVALID' });
  if (Object.hasOwn(plan, 'commands') || !Array.isArray(plan.actions) || plan.actions.length > 30) throw invalid();
  return plan.actions.map(action => {
    if (action?.type === 'command') {
      return { type: 'command', command: parseGitCommands(JSON.stringify({ commands: [action.command] }))[0] };
    }
    if (action?.type !== 'edit' || typeof action.path !== 'string' || !action.path.trim() ||
      action.path.length > 500 || /[\0\r\n\\:"<>|]|^\//.test(action.path) ||
      action.path.split('/').some(part => !part || part === '.' || part === '..')) throw invalid();
    if (Object.hasOwn(action, 'replacements')) {
      if (Object.hasOwn(action, 'content') || Object.hasOwn(action, 'before') ||
        !Array.isArray(action.replacements) || !action.replacements.length || action.replacements.length > 30 ||
        action.replacements.some(edit => typeof edit?.oldText !== 'string' || !edit.oldText ||
          typeof edit.newText !== 'string' || edit.oldText === edit.newText)) throw invalid();
    } else if (typeof action.before !== 'string' || typeof action.content !== 'string') throw invalid();
    return action;
  });
}

function applyGitFileEdit(before, action) {
  const invalid = text => Object.assign(new Error(`Modification Git invalide pour ${action.path} : ${text}`), { code: 'GIT_EDIT_INVALID' });
  if (!action.replacements) {
    if (action.before !== before) throw invalid('le fichier a changé depuis sa lecture.');
    return action.content;
  }
  let content = before;
  for (const replacement of action.replacements) {
    const index = content.indexOf(replacement.oldText);
    if (index < 0 || index !== content.lastIndexOf(replacement.oldText)) {
      throw invalid('le texte à remplacer est absent ou ambigu.');
    }
    content = content.slice(0, index) + replacement.newText + content.slice(index + replacement.oldText.length);
  }
  return content;
}

async function openGitFile(pagePrincipale, name, { create = false } = {}) {
  checkCancellation();
  const button = pagePrincipale.locator('.gf').first().getByRole('button', { name, exact: true });
  if (await button.count()) await button.click({ timeout: CONFIG.timeoutMs });
  else if (create) {
    const executed = await runGitCommand(pagePrincipale, 'code ' + JSON.stringify(name));
    if (!executed.success) throw Object.assign(new Error(executed.output), { code: 'GIT_EDIT_INVALID' });
  } else throw Object.assign(new Error(`Fichier Git introuvable : ${name}`), { code: 'GIT_EDIT_INVALID' });
  await pagePrincipale.waitForFunction(name => {
    const tab = document.querySelector('.gs-tab--file.is-active .gs-tab__label');
    const editor = document.querySelector('.gs-editor textarea.input-textarea');
    // Le point de modification non enregistrée est un élément enfant du label.
    const label = tab && Array.from(tab.childNodes).filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent).join('').trim();
    return label === name && editor && editor.getClientRects().length && !editor.disabled && !editor.readOnly;
  }, name, { timeout: CONFIG.timeoutMs });
  return pagePrincipale.locator('.gs-editor textarea.input-textarea');
}

async function readGitInstructions(pagePrincipale) {
  const instructionsTab = pagePrincipale.getByRole('button', { name: /^CONSIGNES$/i }).filter({ visible: true }).first();
  if (await instructionsTab.isVisible()) await instructionsTab.click();
  const instructions = await pagePrincipale.locator('.code-wb__docs-body:visible').innerText();
  const course = (await pagePrincipale.locator('[wbDocsCourse] .gs-md').allTextContents()).join('\n');
  const files = [];
  const names = await pagePrincipale.locator('.gf').first().locator('.gf__open').allTextContents();
  for (const name of [...new Set(names.map(name => name.trim()))]) {
    checkCancellation();
    const editor = await openGitFile(pagePrincipale, name);
    files.push({ path: name, content: await editor.inputValue() });
  }
  const state = await pagePrincipale.locator('body').innerText();
  return JSON.stringify({ instructions, course, files, currentPage: state });
}

async function editGitFile(pagePrincipale, action, report) {
  const editor = await openGitFile(pagePrincipale, action.path, { create: action.before === '' && typeof action.content === 'string' });
  const before = await editor.inputValue();
  const content = applyGitFileEdit(before, action);
  const directory = path.join(DATA_DIR, 'backups');
  mkdirSync(directory, { recursive: true });
  const backupPath = path.join(directory, `git-file-${Date.now()}-${(report.fileEdits || []).length}.json`);
  writeFileSync(backupPath, JSON.stringify({ url: pagePrincipale.url(), path: action.path, content: before }, null, 2));
  const row = { path: action.path, backupPath, success: false };
  (report.fileEdits ||= []).push(row);
  // Réutiliser les délais variables et le contrôle exact du moteur existant.
  row.insertion = await insertAndMeasure(pagePrincipale, content, { previousSource: before });
  if (!row.insertion.contentMatches || await editor.inputValue() !== content) throw new Error('Saisie Git différente du contenu attendu.');
  checkCancellation();
  const save = pagePrincipale.locator('.gs-filebar').getByRole('button', { name: /^ENREGISTRER(?:\s|$)/i });
  if (await save.isEnabled()) await save.click({ timeout: CONFIG.timeoutMs });
  await pagePrincipale.waitForFunction(() => {
    const note = document.querySelector('.gs-filebar__note');
    const button = Array.from(document.querySelectorAll('.gs-filebar button')).find(button => /^ENREGISTRER(?:\s|$)/i.test(button.innerText.trim()));
    return note && /^Enregistré\./i.test(note.innerText.trim()) && button?.disabled;
  }, undefined, { timeout: CONFIG.timeoutMs });
  // Fermer puis rouvrir le fichier sauvegardé vérifie les retours à la ligne
  // et les caractères exacts, sans dépendre du rendu texte du terminal.
  await pagePrincipale.locator('.gs-tab--file.is-active .gs-tab__close').click({ timeout: CONFIG.timeoutMs });
  const readback = await openGitFile(pagePrincipale, action.path);
  if (await readback.inputValue() !== content) {
    throw new Error(`Enregistrement Git non confirmé pour ${action.path}.`);
  }
  row.saved = true;
  row.success = true;
  return row;
}

function isInformationalGitStderr(command, text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return true;
  return lines.every(line => /^warning:/i.test(line) ||
    (/^git\s+(?:switch|checkout)(?:\s|$)/.test(command) && (
      /^Switched to (?:(?:a new |and reset )?branch) ['"].+['"]\.?$/.test(line) ||
      /^Already on ['"].+['"]\.?$/.test(line) ||
      /^Your branch is up to date with ['"].+['"]\.$/.test(line) ||
      /^HEAD is now at [a-f0-9]+(?:\s.*)?$/i.test(line)
    )));
}

async function runGitCommand(pagePrincipale, command) {
  checkCancellation();
  const terminal = pagePrincipale.locator('app-git-terminal');
  const input = terminal.locator('input.gt__input:visible').first();
  await input.waitFor({ state: 'visible', timeout: CONFIG.timeoutMs });
  await checkYQuestPageNotice(pagePrincipale);
  const previousLines = await terminal.locator('.gt__line').count();
  await input.fill(command);
  await checkYQuestPageNotice(pagePrincipale);
  if (await input.inputValue() !== command) {
    throw new Error('Le terminal Git n’a pas conservé la saisie. Aucune commande envoyée. Reprenez dans Comet.');
  }
  // La commande reste dans le simulateur de la page, jamais dans le shell du PC.
  await input.press('Enter');
  await pagePrincipale.waitForFunction(previous => {
    const terminal = document.querySelector('app-git-terminal');
    const input = terminal?.querySelector('input.gt__input');
    return input && !input.disabled && input.value === '' &&
      terminal.querySelectorAll('.gt__line').length > previous;
  }, previousLines, { timeout: CONFIG.timeoutMs });
  const lines = await terminal.locator('.gt__line').evaluateAll((elements, previous) =>
    elements.slice(previous).map(element => ({ text: element.innerText, error: element.classList.contains('gt__line--err') })), previousLines);
  // Git utilise aussi stderr pour confirmer un changement de branche.
  // La couleur « erreur » du terminal ne suffit donc pas à conclure à un échec.
  const failures = lines.filter(line => line.error && !isInformationalGitStderr(command, line.text));
  return { command, success: !failures.length, output: lines.map(line => line.text).join('\n'),
    informationalStderr: lines.some(line => line.error) && !failures.length };
}

async function solveGitExercise(pagePrincipale, pageAssistant, report) {
  const result = report.steps.git = { success: false, attempts: [], commands: [], fileEdits: [] };
  let feedback = '';
  for (let attempt = 0; attempt <= CONFIG.maxCodeCorrections; attempt++) {
    checkCancellation();
    const instructions = await readGitInstructions(pagePrincipale);
    console.error(`Lecture du terminal Git et des consignes. Tentative ${attempt + 1}/${CONFIG.maxCodeCorrections + 1}…`);
    const response = await requestAssistantSolution(pageAssistant, instructions + feedback, 'git');
    const row = { number: attempt + 1, success: false };
    result.attempts.push(row);
    try {
      const actions = parseGitPlan(response);
      row.actionCount = actions.length;
      if (!actions.length) console.error('Aucune action Git restante proposée. Vérification du résultat par YQuest…');
      for (const action of actions) {
        if (action.type === 'edit') {
          console.error(`Fichier YQuest : modification et enregistrement de ${action.path}…`);
          await editGitFile(pagePrincipale, action, result);
          continue;
        }
        const command = action.command;
        console.error(`Terminal YQuest : ${command}`);
        const executed = await runGitCommand(pagePrincipale, command);
        result.commands.push(executed);
        if (!executed.success) throw Object.assign(new Error(executed.output), { code: 'GIT_COMMAND_FAILED' });
        await wait(randomBetween(CONFIG.minLineDelayMs, CONFIG.maxLineDelayMs));
      }
      checkCancellation();
      result.validation = await validateInterface(pagePrincipale, { kind: 'git' });
      row.success = true;
      result.success = true;
      return result;
    } catch (error) {
      row.error = error.message;
      // Un format invalide, une commande refusée ou un objectif manqué peuvent
      // être corrigés. Une déconnexion ou un arrêt utilisateur restent prioritaires.
      if (!(error instanceof SyntaxError) && !/^Plan Git invalide/.test(error.message) &&
        !['GIT_COMMAND_FAILED', 'GIT_EDIT_INVALID', 'YQUEST_VALIDATION_FAILED'].includes(error.code)) throw error;
      if (attempt === CONFIG.maxCodeCorrections) throw error;
      console.error('Correction Git demandée : ' + error.message);
      feedback = '\nCorrige uniquement ce qui reste à faire. Erreur : ' + error.message +
        '\nCommandes déjà exécutées : ' + JSON.stringify(result.commands) +
        '\nFichiers déjà enregistrés : ' + JSON.stringify(result.fileEdits);
    }
  }
}

async function isLesson(pagePrincipale) {
  return await pagePrincipale.locator('.lv-block').count() > 0;
}

async function isQuiz(pagePrincipale) {
  return await pagePrincipale.locator('.qz-choice').count() > 0;
}

async function main({ maxUnits = Infinity, chooseCourse = true, choose, settings, signal, checkpoint = async () => {}, onProgress = () => {}, quiet = false, singleStep = false } = {}) {
  activeSignal = signal;
  mkdirSync(DATA_DIR, { recursive: true });
  let browser;
  let pagePrincipale;
  let ownedPage;
  let networkWatcher;
  let exitCode = 0;
  const allCourses = settings?.startMode === 'all';
  const visited = new Set();
  let activity;
  let activityStart = 0;

  const report = {
    test: 'integration_api_ui_throttling',
    status: 'running',
    startedAt: new Date().toISOString(),
    steps: {},
    iterations: [],
    exercisesCompleted: 0,
    chapterCompleted: false
  };

  const emit = (phase, message) => onProgress({ phase, message, exercisesCompleted: report.exercisesCompleted, questionBlocksCompleted: report.questionBlocksCompleted || 0 });
  const abortBrowser = () => {
    if (ownedPage) void ownedPage.close().catch(() => {}).then(() => browser?.close().catch(() => {}));
    else if (browser) void browser.close().catch(() => {});
  };
  signal?.addEventListener('abort', abortBrowser, { once: true });
  try {
    checkCancellation();
    emit('connection', 'Connexion au navigateur et à YQuest');
    // Connexion à YQuest et Comet.
    const connection = await connectToTarget(report, {
      chooseCourse, choose, allCourses, prepareAssistant: !allCourses,
      onOwnedPage: page => { ownedPage = page; },
      onBrowser: connected => { browser = connected; if (signal?.aborted) abortBrowser(); }
    });
    browser = connection.browser;
    report.connection = report.steps.connection;

    pagePrincipale = connection.pagePrincipale;
    networkWatcher = watchRateLimits(pagePrincipale, report.network = {});
    activeRateLimitCheck = () => networkWatcher.check();

    const countUnits = () => report.exercisesCompleted + (report.questionBlocksCompleted || 0);
    const selectNextCourse = async () => {
      const selected = await selectCourseFromEvents(pagePrincipale, report, { visited, checkpoint });
      if (!selected) {
        report.status = 'success';
        report.stopReason = 'catalog-exhausted';
        return false;
      }
      activityStart = countUnits();
      activity = { title: selected.title, href: selected.href, status: 'running', exercisesCompleted: 0 };
      report.activities.push(activity);
      emit('navigation', 'Parcours ouvert · ' + selected.title);
      return true;
    };
    const endCourse = (status, reason) => {
      if (!activity) return;
      activity.status = status;
      if (reason) activity.reason = reason;
      activity.exercisesCompleted = countUnits() - activityStart;
      activity = undefined;
    };
    if (allCourses) report.activities = [];
    let nextCourse = allCourses;
    let consecutiveTransitions = 0;
    while (true) {
      checkCancellation();
      await checkpoint();
      checkCancellation();
      emit('navigation', 'Lecture de la page et des transitions');
      if (countUnits() >= maxUnits) {
        report.status = 'success';
        report.stopReason = 'test_limit';
        endCourse('stopped');
        break;
      }
      if (nextCourse) {
        if (!await selectNextCourse()) break;
        consecutiveTransitions = 0;
        nextCourse = false;
      }
      const iteration = {
        number: report.iterations.length + 1,
        startedAt: new Date().toISOString(),
        steps: {}
      };
      report.iterations.push(iteration);
      report.steps = iteration.steps;
      await waitForNextState(pagePrincipale);
      report.steps.progressNotification = await dismissProgressNotification(pagePrincipale);
      if (report.steps.progressNotification.clicked) {
        iteration.finishedAt = new Date().toISOString();
        consecutiveTransitions++;
        if (consecutiveTransitions > 40) throw new Error('Notifications bloquées après 40 transitions.');
        continue;
      }
      report.steps.introduction = await dismissChapterIntroduction(pagePrincipale);
      if (report.steps.introduction.skipped) {
        await waitForNextState(pagePrincipale);
      }
      report.steps.tutorial = await continueToNextExercise(pagePrincipale);

      if (report.steps.tutorial.clicked) {
        if (singleStep) { report.status = 'success'; report.stopReason = 'tutorial_step'; iteration.finishedAt = new Date().toISOString(); break; }
        consecutiveTransitions++;
        if (consecutiveTransitions > 20) {
          throw new Error('Tutoriel bloqué : aucune progression après 20 transitions.');
        }
        iteration.finishedAt = new Date().toISOString();
        await wait(500);
        continue;
      }

      report.steps.courseNavigation = await continueCourse(pagePrincipale);
      if (report.steps.courseNavigation.courseCompleted) {
        if (!allCourses) report.courseCompleted = true;
        iteration.finishedAt = new Date().toISOString();
        if (allCourses) {
          endCourse('completed');
          nextCourse = true;
          continue;
        }
        report.status = 'success';
        break;
      }
      if (report.steps.courseNavigation.clicked) {
        if (report.steps.courseNavigation.chapterCompleted) report.chapterCompleted = true;
        iteration.finishedAt = new Date().toISOString();
        consecutiveTransitions++;
        if (consecutiveTransitions > 40) throw new Error('Navigation bloquée après 40 transitions.');
        await wait(500);
        continue;
      }

      report.steps.chapterCompletion = { detected: await isChapterComplete(pagePrincipale) };
      report.steps.nextChapter = await continueToNextChapter(pagePrincipale);
      if (report.steps.chapterCompletion.detected || report.steps.nextChapter.clicked) {
        if (report.steps.nextChapter.clicked) {
          report.steps.chapterIntroduction = await dismissChapterIntroduction(pagePrincipale, 2000);
        }
        report.chapterCompleted = true;
        iteration.finishedAt = new Date().toISOString();
        if (report.steps.nextChapter.clicked) {
          await wait(500);
          continue;
        }
        if (allCourses) {
          endCourse('chapter-completed');
          nextCourse = true;
          continue;
        }
        report.status = 'success';
        break;
      }
      if (report.steps.nextChapter.detected) {
        throw new Error('Bouton CHAPITRE SUIVANT désactivé : transition impossible.');
      }

      if (await activityNeedsManualAction(pagePrincipale)) {
        const reason = 'Cette activité demande une intervention manuelle. ' + pagePrincipale.url();
        if (allCourses) {
          endCourse('skipped', reason);
          iteration.finishedAt = new Date().toISOString();
          emit('navigation', reason);
          nextCourse = true;
          continue;
        }
        throw Object.assign(new Error(reason),
          { code: 'YQUEST_INTERACTION_UNSUPPORTED', pageState: await readPageState(pagePrincipale) });
      }

      // Une seule solution et une seule insertion à la fois.
      emit('assistant', 'Recherche du panneau Assistant');
      await checkYQuestPageNotice(pagePrincipale);
      const pageAssistant = await discoverAssistant(browser, pagePrincipale, report);
      if (await isQuiz(pagePrincipale)) {
        emit('assistant', 'Traitement du quiz');
        report.steps.quiz = await solveQuiz(pagePrincipale, pageAssistant, report);
        report.exercisesCompleted++;
        consecutiveTransitions = 0;
        iteration.finishedAt = new Date().toISOString();
        writeFileSync(path.join(DATA_DIR, 'report.json'), JSON.stringify(report, null, 2) + '\n');
        continue;
      }
      if (await isLesson(pagePrincipale)) {
        emit('assistant', 'Traitement de la leçon');
        report.steps.lesson = await solveLessonBlock(pagePrincipale, pageAssistant, report);
        report.questionBlocksCompleted = (report.questionBlocksCompleted || 0) + 1;
        consecutiveTransitions = 0;
        iteration.finishedAt = new Date().toISOString();
        writeFileSync(path.join(DATA_DIR, 'report.json'), JSON.stringify(report, null, 2) + '\n');
        await wait(500);
        continue;
      }

      if (await isGitExercise(pagePrincipale)) {
        emit('assistant', 'Résolution dans le terminal Git YQuest');
        await solveGitExercise(pagePrincipale, pageAssistant, report);
        report.exercisesCompleted++;
        consecutiveTransitions = 0;
        iteration.finishedAt = new Date().toISOString();
        writeFileSync(path.join(DATA_DIR, 'report.json'), JSON.stringify(report, null, 2) + '\n');
        continue;
      }

      const workspace = await describeWorkspace(pagePrincipale);
      const workspaceLanguage = normalizeLanguage(workspace.label);
      if ((workspaceLanguage && workspaceLanguage !== 'Go') ||
          workspace.files.some(file => !/\.go$/i.test(file.name))) {
        emit('instructions', 'Lecture des consignes et des fichiers de l’atelier');
        await solveWorkspace(pagePrincipale, pageAssistant, report, {
          readInstructions: readExerciseInstructions, request: requestAssistantSolution,
          insert: insertAndMeasure, validate: validateInterface,
          prepare: (page,diagnostic) => ensureDevelopmentDependencies(page,diagnostic,{checkpoint:async()=>checkCancellation(),wait,
            progress:name=>emit('instructions',`Préparation de ${name} dans le terminal de l’atelier YQuest`)}),
          checkpoint: async () => { checkCancellation(); await checkpoint(); checkCancellation(); },
          backup: async source => {
            const directory = path.join(DATA_DIR, 'backups');
            mkdirSync(directory, { recursive: true });
            writeFileSync(path.join(directory, `workspace-${Date.now()}.json`), JSON.stringify({ url: pagePrincipale.url(), ...source }, null, 2));
          }
        });
        report.exercisesCompleted++;
        consecutiveTransitions = 0;
        iteration.finishedAt = new Date().toISOString();
        writeFileSync(path.join(DATA_DIR, 'report.json'), JSON.stringify(report, null, 2) + '\n');
        continue;
      }

      if (workspaceLanguage !== 'Go' && !workspace.files.some(file => /\.go$/i.test(file.name)) &&
          !await pagePrincipale.locator('th-quest-panel').count()) {
        throw Object.assign(new Error('Aucun atelier de code pris en charge n’a été identifié. Aucun contenu remplacé.'),
          { code: 'YQUEST_WORKSPACE_UNSUPPORTED', workspace });
      }
      emit('instructions', 'Lecture des consignes et du code source');
      const instructions = await extractInstructions(
        pagePrincipale,
        report
      );

      report.steps.instructions = {
        ...report.steps.instructions,
        success: true,
        characters: instructions.length
      };

      emit('assistant', 'Attente de la réponse de l’assistant');
      const generatedSolution = await requestAssistantSolution(
        pageAssistant,
        instructions
      );
      const solution = prepareGoSolution(generatedSolution);
      report.steps.goSyntax = { success: true, tool: 'gofmt', formatted: solution !== generatedSolution };

      report.steps.assistantRequest = {
        success: true,
        solutionCharacters: solution.length,
        waitedMs: CONFIG.assistantWaitMs
      };

      emit('insertion', 'Insertion séquentielle du code');
      checkCancellation();
      report.steps.editorReset = await resetEditor(
        pagePrincipale
      );

      report.steps.insertion = await insertAndMeasure(
        pagePrincipale,
        solution
      );

      if (!report.steps.insertion.contentMatches) {
        throw new Error(
          'Insertion incorrecte. Validation annulée.'
        );
      }

      emit('validation', 'Vérification du résultat sur YQuest');
      report.steps.validation = await validateWithCorrections(
        pagePrincipale, pageAssistant, instructions, solution, report
      );

      report.exercisesCompleted++;
      consecutiveTransitions = 0;
      iteration.finishedAt = new Date().toISOString();
      // Sauvegarder chaque exercice avant de passer au suivant.
      writeFileSync(path.join(DATA_DIR, 'report.json'), JSON.stringify(report, null, 2) + '\n');
      await waitForNextState(pagePrincipale);
      await wait(500);
    }

  } catch (error) {
    const cancelled = signal?.aborted || error.code === 'USER_CANCELLED';
    exitCode = cancelled ? 0 : 1;
    if (exitCode) console.error('Erreur : ' + error.message);
    report.status = cancelled ? 'cancelled' : 'error';
    if (activity) {
      activity.status = cancelled ? 'stopped' : 'error';
      activity.reason = error.message;
      activity.exercisesCompleted = report.exercisesCompleted + (report.questionBlocksCompleted || 0) - activityStart;
    }
    if (report.selection?.status === 'waiting_for_choice') report.selection.status = report.status;
    report.error = cancelled ? 'Session arrêtée.' : error.message;
    if (error.code && !cancelled) report.errorCode = error.code;
    if (error.pageState && !cancelled) report.pageState = error.pageState;
    if (!cancelled && pagePrincipale?.url) {
      const current = URL.parse(pagePrincipale.url());
      if (current?.hostname === 'ynov.vimtails.fr') {
        report.failureContext = { path: current.pathname, course: activity?.title || report.selection?.selected?.title };
        const heading = await pagePrincipale.locator?.('h1:visible, .gs-title:visible, .ex-title:visible').first()
          .innerText({ timeout: 800 }).catch(() => undefined);
        if (heading) report.failureContext.heading = heading.trim().slice(0, 180);
      }
    }
    if (error.codeResult && !cancelled) report.codeResult = error.codeResult;
    if (error.workspace && !cancelled) report.workspace = error.workspace;
  } finally {
    networkWatcher?.stop();
    activeRateLimitCheck = undefined;
    signal?.removeEventListener('abort', abortBrowser);
    await ownedPage?.close().catch(() => {});
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        exitCode = 1;
        report.status = 'error';
        report.closeError = error.message;
      }
    }

    report.finishedAt = new Date().toISOString();

    try {
      writeFileSync(path.join(DATA_DIR, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    } catch (error) {
      exitCode = 1;
      report.status = 'error';
      report.reportWriteError = error.message;
    }
    if (!quiet) { console.log(JSON.stringify(report, null, 2)); process.exitCode = exitCode; }
    activeSignal = undefined;
    onProgress({ phase: 'finished', report });
  }
  return report;
}

module.exports = { main, CONFIG, connectToTarget };

if (require.main === module) main({ chooseCourse: !process.argv.includes('--reprendre') });
