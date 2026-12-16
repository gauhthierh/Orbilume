'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function buildAssistantHelper() {
  const directory = path.join(process.env.COMET_DATA_DIR || __dirname, '.native');
  const executable = path.join(directory, 'AssistantPanel.exe');
  const source = path.join(__dirname, 'AssistantPanel.cs');
  if (fs.existsSync(executable) && fs.statSync(executable).mtimeMs >= fs.statSync(source).mtimeMs) return executable;
  const windows = process.env.SystemRoot || 'C:\\Windows';
  const framework = ['Framework64', 'Framework'].map(architecture =>
    path.join(windows, 'Microsoft.NET', architecture, 'v4.0.30319'))
    .find(directory => fs.existsSync(path.join(directory, 'csc.exe')));
  if (!framework) throw new Error('Compilateur .NET Windows introuvable pour le bouton Assistant.');
  fs.mkdirSync(directory, { recursive: true });
  // Le compilateur système ne peut pas lire un chemin à l’intérieur d’app.asar.
  const nativeSource = path.join(directory, 'AssistantPanel.cs');
  fs.copyFileSync(source, nativeSource);
  const result = spawnSync(path.join(framework, 'csc.exe'), [
    '/nologo', '/target:exe', `/out:${executable}`,
    ...['UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll'].map(name =>
      `/reference:${path.join(framework, 'WPF', name)}`), nativeSource
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (result.error || result.status !== 0) {
    throw new Error('Compilation du bouton Assistant impossible : ' + (result.error?.message || result.stdout || result.stderr));
  }
  return executable;
}

function openNativeAssistant(title, { inspect = false } = {}) {
  const executable = buildAssistantHelper();
  const result = spawnSync(executable, [title, ...(inspect ? ['--inspect'] : [])], {
    encoding: 'utf8', windowsHide: true, timeout: 25000
  });
  if (result.error || result.status !== 0) {
    throw new Error('Ouverture du panneau Assistant impossible : ' + (result.error?.message || result.stderr.trim()));
  }
  return JSON.parse(result.stdout);
}

const MAC_ASSISTANT_SCRIPT = `on findAssistantButton(container, levelsLeft)
  if levelsLeft < 1 then return missing value
  tell application "System Events"
    set elementRole to role of container
    -- Ne jamais parcourir ni cliquer le contenu de la page web.
    if elementRole is "AXWebArea" then return missing value
    if elementRole is "AXButton" or elementRole is "AXMenuButton" then
      set buttonLabel to ""
      try
        set buttonLabel to (name of container) as text
      end try
      try
        set buttonLabel to buttonLabel & " " & (description of container as text)
      end try
      if buttonLabel contains "assistant" and buttonLabel does not contain "close" and buttonLabel does not contain "fermer" then
        if enabled of container then return container
      end if
      return missing value
    end if
    if elementRole is not in {"AXWindow", "AXToolbar", "AXGroup", "AXSplitGroup", "AXScrollArea"} then return missing value
    set children to UI elements of container
    repeat with childElement in children
      set foundButton to my findAssistantButton(childElement, levelsLeft - 1)
      if foundButton is not missing value then return foundButton
    end repeat
  end tell
  return missing value
end findAssistantButton

on run argv
  set pageTitle to item 1 of argv
  set strategy to item 2 of argv
  tell application "System Events"
    if not (exists process "Comet") then error "Comet n'est pas ouvert."
    tell process "Comet"
      set frontmost to true
      set targetWindow to missing value
      repeat with candidate in windows
        if (name of candidate) starts with pageTitle then
          set targetWindow to candidate
          exit repeat
        end if
      end repeat
      if targetWindow is missing value then error "Fenetre YQuest introuvable dans Comet."
      try
        set value of attribute "AXMinimized" of targetWindow to false
      end try
      perform action "AXRaise" of targetWindow
      try
        set index of targetWindow to 1
      end try
      delay 0.3
      if not frontmost then error "Comet n'est pas au premier plan."
      if not ((name of window 1) starts with pageTitle) then error "La fenetre YQuest n'est pas au premier plan."
      if strategy is not "shortcut" then
        set assistantButton to missing value
        try
          set assistantButton to my findAssistantButton(targetWindow, 9)
        end try
        if assistantButton is not missing value then
          try
            perform action "AXPress" of assistantButton
            return "macos-toolbar"
          end try
        end if
      end if
      keystroke "a" using {option down}
    end tell
  end tell
  return "macos-shortcut"
end run`;

function openMacAssistant(title, { run = spawnSync, strategy = 'auto' } = {}) {
  if (typeof title !== 'string' || !title.trim()) throw Object.assign(new Error('Titre YQuest absent : ouverture de l’Assistant Mac annulée.'),
    { code: 'MAC_ASSISTANT_OPEN_FAILED' });
  // Le titre reste un argument : il n'est jamais injecté dans l'AppleScript.
  const result = run('/usr/bin/osascript', ['-l', 'AppleScript', '-', title, strategy], {
    input: MAC_ASSISTANT_SCRIPT, encoding: 'utf8', timeout: 25000, windowsHide: true
  });
  if (result.error || result.status !== 0) {
    const details = result.error?.message || result.stderr?.trim() || 'Aucune réponse de macOS.';
    const automation = /-1743|apple events|év[eé]nements apple/i.test(details);
    const permission = automation || /-25211|\b1002\b|assistive|accessibility|not authorized|not allowed.*keystrokes/i.test(details);
    if (permission) {
      // Afficher le panneau officiel ; l'autorisation doit être accordée par
      // l'utilisateur, pas modifiée par le programme.
      try {
        run('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_' + (automation ? 'Automation' : 'Accessibility')],
          { encoding: 'utf8', timeout: 5000, windowsHide: true });
      } catch { /* Conserver le diagnostic de permission même si Réglages ne s'ouvre pas. */ }
      throw Object.assign(new Error('macOS doit autoriser Comet Studio / Electron (ou Terminal en mode CLI) à contrôler Comet. ' +
        'Dans Réglages Système > Confidentialité et sécurité, autorisez cette application dans Accessibilité et ' +
        'autorisez System Events dans Automatisation, puis relancez la session. Cette autorisation initiale permet ensuite l’ouverture automatique de l’Assistant.'),
      { code: 'MAC_AUTOMATION_PERMISSION_REQUIRED', details });
    }
    throw Object.assign(new Error('Ouverture automatique de l’Assistant sur Mac impossible : ' + details),
      { code: 'MAC_ASSISTANT_OPEN_FAILED' });
  }
  const method = result.stdout?.trim();
  if (!['macos-toolbar', 'macos-shortcut'].includes(method)) {
    throw Object.assign(new Error('macOS n’a pas confirmé l’action sur le panneau Assistant.'),
      { code: 'MAC_ASSISTANT_OPEN_FAILED', details: result.stdout?.trim() });
  }
  return { clicked: true, method };
}

async function readDockedSidebar(browser, page, diagnostics) {
  const main = await page.evaluate(() => ({ outer: outerWidth, inner: innerWidth, pixelRatio: devicePixelRatio }));
  const gap = main.outer - main.inner;
  if (diagnostics) Object.assign(diagnostics, { main, candidates: [] });
  for (const candidate of browser.contexts().flatMap(context => context.pages())) {
    if (!/^https:\/\/(?:www\.)?perplexity\.ai\/sidecar(?:[/?]|$)/i.test(candidate.url())) continue;
    try {
      const view = await candidate.evaluate(() => ({
        width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio,
        visible: document.visibilityState === 'visible', focused: document.hasFocus()
      }));
      if (diagnostics) diagnostics.candidates.push({ url: candidate.url(), ...view });
      // Une cible CDP peut garder son dernier viewport une fois repliée.
      // Le retrait de place dans YQuest confirme que le panneau est déployé.
      // Le zoom de YQuest peut différer de celui du panneau (notamment sur Mac).
      const zoomGap = main.pixelRatio && view.pixelRatio
        ? main.outer - main.inner * main.pixelRatio / view.pixelRatio : gap;
      const besidePage = [gap, zoomGap].some(space => space >= view.width && space - view.width < 150);
      // Certaines versions affichent un panneau superposé. Il doit alors avoir
      // réellement reçu le focus, et pas seulement conserver un viewport CDP.
      const focusedOverlay = view.visible === true && view.focused === true;
      if (view.width >= 180 && view.height >= 100 && view.visible !== false && (besidePage || focusedOverlay)) {
        return { url: candidate.url(), width: view.width, height: view.height,
          detection: besidePage ? 'docked' : 'focused-overlay' };
      }
    } catch { /* Une cible peut disparaître pendant l'ouverture. */ }
  }
  return null;
}

async function ensureAssistantPanel(browser, page, report, {
  allowFocus = true, platform = process.platform, mode = process.env.COMET_ASSISTANT_MODE || 'auto',
  open = platform === 'darwin' ? openMacAssistant : openNativeAssistant, readLayout = readDockedSidebar,
  fallback = platform === 'darwin' ? title => openMacAssistant(title, { strategy: 'shortcut' }) : null,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now
} = {}) {
  report.assistantPanel = { success: false, open: false, clicked: false, platform, mode, attempts: [] };
  const diagnostics = {};
  let layout = await readLayout(browser, page, diagnostics);
  let clicked = false;
  const tryOpen = async opener => {
    try {
      const native = await opener(await page.title());
      clicked = native?.clicked !== false;
      report.assistantPanel.method = native?.method || (platform === 'darwin' ? 'macos-shortcut' : 'windows-toolbar');
      report.assistantPanel.clicked = clicked;
      report.assistantPanel.attempts.push({ method: report.assistantPanel.method, clicked });
    } catch (error) {
      Object.assign(report.assistantPanel, { error: error.message, errorCode: error.code, details: error.details, diagnostics });
      throw error;
    }
  };
  const waitForPanel = async milliseconds => {
    const deadline = now() + milliseconds;
    while (!layout && now() < deadline) {
      await wait(250);
      layout = await readLayout(browser, page, diagnostics);
    }
  };
  if (!layout) {
    if (allowFocus && mode !== 'manual' && (['win32', 'darwin'].includes(platform) || open !== openNativeAssistant)) {
      await page.bringToFront();
      console.error('Ouverture automatique du panneau Assistant' + (platform === 'darwin' ? ' sur macOS' : '') + '…');
      await tryOpen(open);
      // Une seule méthode de secours, après vérification : ne pas retaper un
      // raccourci qui vient d'ouvrir le panneau et le refermer aussitôt.
      if (platform === 'darwin' && fallback && report.assistantPanel.method === 'macos-toolbar') {
        await waitForPanel(8000);
        if (!layout) {
          layout = await readLayout(browser, page, diagnostics);
          if (!layout) {
            console.error('Panneau non détecté après le bouton : ouverture avec le raccourci Comet…');
            await tryOpen(fallback);
          }
        }
      }
    } else {
      console.error('Ouvrez le panneau Assistant avec le bouton de Comet. Attente de 15 secondes…');
    }
    await waitForPanel(15000);
  }
  if (!layout) {
    const error = Object.assign(new Error(!allowFocus || mode === 'manual'
      ? 'Ouvrez manuellement le panneau Assistant dans l’onglet YQuest de Comet, puis reprenez la session. Aucune requête envoyée.'
      : 'Comet n’a pas confirmé l’ouverture du panneau Assistant après la tentative automatique. Les méthodes et dimensions observées figurent dans assistantPanel du rapport. Aucune requête envoyée.'),
    { code: 'ASSISTANT_PANEL_NOT_OPEN' });
    Object.assign(report.assistantPanel, { error: error.message, errorCode: error.code, diagnostics });
    throw error;
  }
  report.assistantPanel = { ...report.assistantPanel, success: true, open: true, clicked, ...layout };
  return report.assistantPanel;
}

module.exports = { buildAssistantHelper, openNativeAssistant, openMacAssistant, readDockedSidebar, ensureAssistantPanel };
