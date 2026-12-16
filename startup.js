'use strict';

const { existsSync } = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeCDPUrl, cometExecutablePath } = require('./app/connection.cjs');
const { withReadOnlyRetry } = require('./app/adapters/platform-network.cjs');
const { createInterface } = require('node:readline/promises');
const path = require('node:path');

const DASHBOARD_URL = 'https://ynov.vimtails.fr/home/dashboard';
const EVENTS_URL = 'https://ynov.vimtails.fr/home/events';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function isCDPReady(cdpUrl) {
  try {
    const endpoint = new URL(normalizeCDPUrl(cdpUrl));
    if (endpoint.protocol === 'ws:') endpoint.protocol = 'http:';
    if (endpoint.protocol === 'wss:') endpoint.protocol = 'https:';
    const url = new URL('/json/version', endpoint);
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const version = await response.json();
    return typeof version.webSocketDebuggerUrl === 'string' && /^wss?:/.test(version.webSocketDebuggerUrl);
  } catch {
    return false;
  }
}

function findCometExecutable({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const home = require('node:os').homedir();
  if (env.COMET_EXECUTABLE) {
    const explicit = cometExecutablePath(env.COMET_EXECUTABLE, platform);
    if (!exists(explicit)) throw new Error('Exécutable Comet introuvable au chemin configuré. Corrigez-le dans les réglages ou laissez la détection automatique.');
    return explicit;
  }
  const candidates = [];
  if (platform === 'win32') candidates.push(
    path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'Perplexity', 'Comet', 'Application', 'comet.exe'),
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Perplexity', 'Comet', 'Application', 'comet.exe'),
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs', 'Comet', 'Application', 'comet.exe'));
  if (platform === 'darwin') candidates.push(
    '/Applications/Comet.app/Contents/MacOS/Comet',
    path.join(home, 'Applications/Comet.app/Contents/MacOS/Comet'));
  if (platform === 'linux') candidates.push('/usr/bin/comet', '/opt/comet/comet', path.join(home, '.local/bin/comet'));
  const executable = candidates.filter(Boolean).find(candidate => exists(candidate));
  if (!executable) throw new Error(platform === 'linux'
    ? 'Comet introuvable. Perplexity ne distribue actuellement pas Comet pour Linux. Vous pouvez utiliser la démonstration ou une connexion CDP compatible déjà accessible.'
    : 'Comet introuvable. Sélectionnez son exécutable dans les réglages.');
  return executable;
}

function buildCometArguments(cdpUrl, userDataDir, startUrl = DASHBOARD_URL) {
  const url = new URL(normalizeCDPUrl(cdpUrl));
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Démarrage automatique possible uniquement pour un point CDP HTTP local.');
  }
  const args = [
    `--remote-debugging-port=${url.port || '80'}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check'
  ];
  if (userDataDir) args.push(`--user-data-dir=${path.resolve(userDataDir)}`);
  const destination=new URL(startUrl);
  if(destination.protocol!=='https:'||destination.username||destination.password)throw new Error('Page de démarrage Comet invalide.');
  args.push(destination.href);
  return args;
}

async function launchComet(executable, args) {
  // Pas de shell : les chemins avec espaces restent des arguments distincts.
  const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return child;
}

async function readCometProcessState({ platform = process.platform, env = process.env, run = promisify(execFile) } = {}) {
  if (platform === 'win32') {
    try {
      const tasklist = path.win32.join(env.SystemRoot || 'C:\Windows', 'System32', 'tasklist.exe');
      const filters = ['/FI', 'IMAGENAME eq comet.exe'];
      if (env.USERDOMAIN && env.USERNAME) filters.push('/FI', 'USERNAME eq ' + env.USERDOMAIN + '\\' + env.USERNAME);
      const { stdout } = await run(tasklist, [...filters, '/FO', 'CSV', '/NH'], { timeout: 3000, windowsHide: true });
      return { running: /^"comet\.exe","\d+",/im.test(stdout), ports: [] };
    } catch { return { running: null, ports: [] }; }
  }
  if (platform !== 'darwin') return { running: false, ports: [] };
  try {
    const { stdout } = await run('/usr/bin/pgrep', ['-x', 'Comet'], { timeout: 2000 });
    const pids = stdout.trim().split(/\s+/).filter(pid => /^\d+$/.test(pid));
    if (!pids.length) return { running: false, ports: [] };
    const result = await run('/bin/ps', ['-p', pids.join(','), '-o', 'args='], { timeout: 2000 });
    const ports = [...result.stdout.matchAll(/(?:^|\s)--remote-debugging-port(?:=|\s+)(\d+)(?=\s|$)/g)].map(match => Number(match[1]));
    return { running: true, ports };
  } catch (error) {
    return { running: error.code === 1 ? false : null, ports: [] };
  }
}

async function ensureCometRunning(report, options = {}) {
  const {
    env = process.env, cdpUrl: inputUrl = 'http://localhost:9222', userDataDir = env.COMET_USER_DATA_DIR,
    probe = isCDPReady, launch = launchComet, wait = sleep,
    timeoutMs = 45000, now = Date.now, progress = message => console.error(message),
    platform = process.platform, processState = () => readCometProcessState({ platform, env })
  } = options;
  let cdpUrl;
  try { cdpUrl = normalizeCDPUrl(inputUrl); } catch (error) {
    report.startup = { success: false, started: false, platform, reason: 'invalid_endpoint' };
    throw error;
  }
  report.startup = { success: false, started: false, cdpUrl, platform };
  progress('Vérification de la connexion à Comet…');
  if (await probe(cdpUrl)) {
    report.startup.success = true;
    progress('Comet est ouvert et la connexion locale est prête.');
    return;
  }
  const state = await processState();
  const port = Number(new URL(cdpUrl).port || '80');
  if (state.running && !state.ports.includes(port)) {
    // Sur Mac, fermer la dernière fenêtre ne quitte pas l'application.
    if (await probe(cdpUrl)) { report.startup.success = true; return; }
    report.startup.reason = 'restart_required';
    const instruction = platform === 'darwin'
      ? 'Sur macOS, choisissez Comet > Quitter Comet (⌘Q). Fermer les fenêtres ne suffit pas.'
      : 'Quittez entièrement Comet depuis son menu, puis relancez la connexion dans Orbilume.';
    throw Object.assign(new Error('Comet est déjà ouvert sans la connexion locale demandée. ' + instruction), { code: 'COMET_RESTART_REQUIRED' });
  }
  let child;
  if (!state.running) {
    const args = buildCometArguments(cdpUrl, userDataDir, options.startUrl);
    if (options.background && process.platform === 'win32') args.unshift('--start-minimized');
    const executable = options.executable ? cometExecutablePath(options.executable, platform) : findCometExecutable({ platform, env });
    report.startup.executable = executable;
    progress('Ouverture de Comet et activation de la connexion locale…');
    try { child = await launch(executable, args); } catch (error) {
      report.startup.reason = 'launch_failed';
      throw Object.assign(new Error('Impossible de lancer Comet : ' + error.message), { code: 'COMET_LAUNCH_FAILED' });
    }
    report.startup.started = true;
  } else {
    progress('Comet est déjà lancé avec ce port. Attente de la connexion locale…');
  }
  const started = now();
  const deadline = started + timeoutMs;
  let nextProgress = started + 5000;
  while (now() < deadline) {
    if (await probe(cdpUrl)) {
      report.startup.success = true;
      progress('Connexion locale à Comet établie.');
      return;
    }
    if (child?.exitCode != null && child.exitCode !== 0) {
      report.startup.reason = 'browser_exited';
      throw Object.assign(new Error(`Comet s’est arrêté au démarrage (code ${child.exitCode}). Vérifiez son ouverture manuelle et l’exécutable configuré.`), { code: 'COMET_LAUNCH_FAILED' });
    }
    const current = now();
    if (current >= nextProgress) {
      progress(`Attente de Comet… ${Math.floor((current - started) / 1000)} s / ${Math.ceil(timeoutMs / 1000)} s`);
      nextProgress = current + 5000;
    }
    await wait(500);
  }
  report.startup.reason = 'cdp_timeout';
  const restart = platform === 'darwin' ? 'Quittez entièrement Comet avec ⌘Q, puis relancez « Ouvrir / connecter Comet ». Fermer les fenêtres ne suffit pas.'
    : 'S’il était déjà ouvert sans connexion CDP, fermez toutes ses fenêtres puis relancez le script.';
  throw Object.assign(new Error('Comet ne répond pas sur ' + cdpUrl + '. ' + restart), { code: 'COMET_CDP_TIMEOUT' });
}

async function listAvailableCourses(page, { timeoutMs = 15000, progress = message => console.error(message), diagnostics = {} } = {}) {
  const loginPage = () => /\/(?:auth\/)?(?:login|connexion)(?:[/?#]|$)/i.test(page.url?.() || '');
  const requireSession = () => {
    diagnostics.state = 'auth-required';
    return Object.assign(new Error('Le catalogue YQuest demande une connexion. Connectez-vous dans Comet, puis reprenez.'), {
      code: 'YQUEST_CATALOG_AUTH_REQUIRED'
    });
  };
  if (loginPage()) throw requireSession();
  try {
    await page.locator('article.ev').first().waitFor({ state: 'visible', timeout: timeoutMs });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    if (loginPage()) throw requireSession();
    diagnostics.state = 'catalog-not-visible';
    throw Object.assign(new Error('Les cartes du catalogue YQuest ne se sont pas affichées dans le délai prévu.', {cause:error}), {
      code: 'YQUEST_CATALOG_UNAVAILABLE'
    });
  }
  progress('Cartes des parcours détectées. Lecture des inscriptions…');
  // YQuest charge les inscriptions et les liens Continuer après les cartes.
  // Un libellé inconnu est un état chargé, pas une inscription en attente.
  // Une carte incomplète ne doit pas bloquer les autres indéfiniment.
  diagnostics.partial = false;
  try {
    await page.waitForFunction(() => {
      const cards = Array.from(document.querySelectorAll('article.ev'));
      return cards.length > 0 && cards.every(card => {
        if (card.dataset.state === 'locked') return true;
        const action = card.querySelector('.ev-cta');
        return action && action.textContent.trim() && action.getClientRects().length &&
          !action.disabled && action.getAttribute('aria-disabled') !== 'true';
      });
    }, undefined, { timeout: timeoutMs });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    diagnostics.partial = true;
    progress('Certaines cartes restent incomplètes. Récupération des parcours déjà accessibles…');
  }
  const cards = await page.locator('article.ev').evaluateAll(elements => elements.map((card, cardIndex) => {
    const action = card.querySelector('.ev-cta');
    const actionText = action?.textContent.trim().replace(/\s+/g, ' ');
    return {
      cardIndex,
      joined: card.dataset.state === 'joined',
      title: card.querySelector('.ev-link')?.textContent.trim(),
      href: card.querySelector('.ev-link')?.getAttribute('href'),
      level: card.querySelector('.ev-level')?.textContent.trim().replace(/\s+/g, ' ') || '',
      action: actionText,
      available: Boolean(card.dataset.state !== 'locked' && action && action.getClientRects().length && !action.disabled &&
        action.getAttribute('aria-disabled') !== 'true' && /^(Participer|Continuer|Commencer)$/i.test(actionText))
    };
  }));
  const available = cards.filter(card => {
    if (!card.available || !card.title || !card.href) return false;
    try {
      const url = new URL(card.href, EVENTS_URL);
      return url.origin === new URL(EVENTS_URL).origin && !url.username && !url.password && /^\/events\/[^/]+\/?$/.test(url.pathname);
    } catch { return false; }
  });
  diagnostics.totalCards = cards.length;
  diagnostics.availableCount = available.length;
  diagnostics.excluded = cards.filter(card => !available.includes(card)).map(card => ({ title: card.title || '', action: card.action || '' }));
  progress(`${available.length} parcours accessible(s) récupéré(s) sur ${cards.length} cartes.`);
  return available;
}

function cancelled() {
  return Object.assign(new Error('Sélection annulée.'), { code: 'USER_CANCELLED' });
}

async function askCourseSelection(courses, { input = process.stdin, output = process.stderr } = {}) {
  if (!courses.length) throw new Error('Aucun parcours disponible.');
  output.write('\nParcours disponibles :\n');
  courses.forEach((course, index) => output.write(
    `  ${index + 1}. ${course.title}${course.level ? ` — ${course.level}` : ''}${course.joined || /^Continuer$/i.test(course.action) ? ' (déjà inscrit)' : ''}\n`
  ));
  const terminal = createInterface({ input, output, terminal: Boolean(input.isTTY) });
  const abort = new AbortController();
  terminal.once('close', () => abort.abort());
  try {
    while (true) {
      let answer;
      try {
        answer = (await terminal.question('\nQuel parcours démarrer ? Numéro, ou q pour quitter : ', { signal: abort.signal })).trim();
      } catch (error) {
        if (abort.signal.aborted) throw cancelled();
        throw error;
      }
      if (/^(q|quitter)$/i.test(answer)) throw cancelled();
      const index = /^\d+$/.test(answer) ? Number(answer) - 1 : -1;
      if (index >= 0 && index < courses.length) return courses[index];
      output.write(`Choisissez un numéro de 1 à ${courses.length}.\n`);
    }
  } finally {
    terminal.close();
  }
}

async function selectDefaultDifficulty(page) {
  const dialog = page.locator('[role="dialog"]:visible').first();
  if (!await dialog.isVisible()) return { detected: false };
  const text = await dialog.innerText();
  if (!/Facile|difficulté|Choisir.*niveau/i.test(text)) {
    const enroll = dialog.getByRole('button', { name: /^(Participer|S.inscrire|Rejoindre|Commencer.*)$/i }).first();
    if (await enroll.isVisible()) {
      await enroll.click();
      await dialog.waitFor({ state: 'hidden', timeout: 15000 });
      return { detected: false, enrollmentConfirmed: true };
    }
    return { detected: false };
  }
  const easy = dialog.getByRole('button', { name: /^Facile(?:\s|$)/i }).first();
  if (await easy.isVisible()) await easy.click();
  else {
    const radio = dialog.getByRole('radio', { name: /^Facile(?:\s|$)/i }).first();
    if (await radio.isVisible()) await radio.check();
    else if (!await dialog.getByRole('button', { name: /^Passer en Facile$/i }).isVisible()) {
      throw new Error('Difficulté Facile indisponible.');
    }
  }
  const confirm = dialog.getByRole('button', {
    name: /^(Participer|Commencer.*|Confirmer|Valider|C.est parti.*|Passer en Facile|S.inscrire|Rejoindre)$/i
  }).first();
  if (await confirm.isVisible()) await confirm.click();
  await dialog.waitFor({ state: 'hidden', timeout: 15000 });
  return { detected: true, selected: 'Facile' };
}

async function selectCourseFromEvents(page, report, { choose = askCourseSelection, visited, checkpoint = async () => {} } = {}) {
  console.error('Chargement de vos parcours YQuest…');
  const catalog = {};
  report.selection = { available: [], status: 'loading', catalog };
  let courses;
  try {
    courses = await withReadOnlyRetry(page, async () => {
      await checkpoint();
      if (new URL(page.url()).pathname !== '/home/events') {
        if (page.url() !== DASHBOARD_URL) {
          console.error('Ouverture du tableau de bord YQuest…');
          await page.goto(DASHBOARD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
        await require('./app/authentication.cjs').ensureAuthenticated(page,'yquest',{diagnostics:report.authentication||=( {})});
        console.error('Ouverture de la page des parcours YQuest…');
        const events = page.locator('a[href="/home/events"]:visible').first();
        if (await events.count()) {
          await events.click();
          await page.waitForURL(EVENTS_URL, { timeout: 30000 });
        } else await page.goto(EVENTS_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      }
      await require('./app/authentication.cjs').ensureAuthenticated(page,'yquest',{diagnostics:report.authentication||=( {})});
      return listAvailableCourses(page, { diagnostics: catalog });
    }, { diagnostics: catalog.network = {} });
  } catch (error) {
    report.selection.status = 'error';
    if (error.code === 'YQUEST_RATE_LIMITED') throw error;
    throw new Error(`Liste des parcours inaccessible sur ${page.url()}. Vérifiez votre connexion à YQuest dans Comet. ${error.message}`);
  }
  const identity = course => new URL(course.href, EVENTS_URL).pathname.replace(/\/$/, '');
  if (visited) {
    courses = courses.filter(course => (course.joined || /^continuer$/i.test(course.action)) && !visited.has(identity(course)));
    if (!courses.length) {
      report.selection.status = 'catalog-exhausted';
      return null;
    }
  }
  if (!courses.length) {
    report.selection.status = 'error';
    throw new Error('Aucun parcours accessible : vérifiez les inscriptions et le chargement des cartes dans Comet. Les parcours verrouillés ne sont pas proposés.');
  }
  report.selection = { ...report.selection, available: courses.map(course => course.title), status: 'waiting_for_choice' };
  if (!visited) console.error('La liste est prête. Choisissez le parcours à démarrer.');
  const selected = visited ? courses[0] : await choose(courses);
  await checkpoint();
  if (!courses.includes(selected)) throw new Error('Sélection de parcours inconnue.');
  report.selection = { ...report.selection, status: 'selected', title: selected.title, action: selected.action };
  const link = page.locator('article.ev .ev-link').filter({ hasText: selected.title });
  const links = await link.evaluateAll((elements, target) => elements.flatMap((element, index) =>
    element.textContent.trim() === target.title && element.getAttribute('href') === target.href ? [index] : []), selected);
  if (links.length !== 1) throw new Error('La liste des parcours a changé. Relancez la sélection.');
  const card = link.nth(links[0]).locator('xpath=ancestor::article[1]');
  const action = card.locator('.ev-cta');
  const label = (await action.textContent()).trim().replace(/\s+/g, ' ');
  if (label !== selected.action || visited && !(/^continuer$/i.test(label) ||
      /^commencer$/i.test(label) && await card.getAttribute('data-state') === 'joined')) {
    throw new Error('Le statut du parcours YQuest a changé. Aucune inscription envoyée.');
  }
  await action.click({ timeout: 15000 });
  // L'inscription peut ouvrir un choix de difficulté avant la navigation.
  await page.waitForFunction(() => location.pathname !== '/home/events' ||
    Array.from(document.querySelectorAll('[role="dialog"]')).some(dialog => dialog.getClientRects().length),
  undefined, { timeout: 15000 });
  report.selection.difficulty = await selectDefaultDifficulty(page);
  await page.waitForURL(url => /^\/events\//.test(url.pathname), { timeout: 30000 });
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  report.selection.pageUrl = page.url();
  report.selection.status = 'opened';
  visited?.add(identity(selected));
  return selected;
}

module.exports = {
  DASHBOARD_URL, EVENTS_URL, isCDPReady, findCometExecutable, buildCometArguments,
  ensureCometRunning, readCometProcessState, listAvailableCourses, askCourseSelection, selectDefaultDifficulty, selectCourseFromEvents
};
