'use strict';
const { app, BrowserWindow, ipcMain, Menu, dialog, shell, utilityProcess } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Sessions } = require('./sessions.cjs');
const { readSettings, saveSettings } = require('./settings.cjs');
const { diagnose, openBrowser } = require('./diagnostics.cjs');
const { listAdapters } = require('./adapters/index.cjs');
const { createTelemetry } = require('./telemetry.cjs');
const { createUpdates } = require('./updates.cjs');
const {credentialStatus,saveCredentials,deleteCredentials}=require('./credentials.cjs');
// Répertoire isolé pour les tests, jamais utilisé pour les sessions utilisateur.
if (process.env.COMET_STUDIO_TEST_DATA) app.setPath('userData', process.env.COMET_STUDIO_TEST_DATA);
// Preserve the existing Electron profile path for installed versions.
app.setName('Comet Studio');
let window;
let sessions;
let closing = false;
let settings;
let openingBrowser = false;
let preparingSessionBrowser;
let fileDialogs = 0;
let updates;
const verifyTelemetry = Boolean(process.env.COMET_STUDIO_TEST_DATA) && process.env.COMET_TEST_TELEMETRY === '1';
const telemetry = createTelemetry({
  dsn: app.isPackaged && (!process.env.COMET_STUDIO_TEST_DATA || verifyTelemetry) ? require('../package.json').orbilumeSentryDsn : null,
  version: app.getVersion(),
  verification: verifyTelemetry
});
const reportError = (source, details) => { void telemetry.report(source, details); };
const entry = path.join(__dirname, 'renderer', 'index.html');
async function showFileDialog(method, options) {
  fileDialogs++;
  try { return await dialog[method](window, options); }
  finally { fileDialogs--; }
}
async function startupFailed(error) {
  const sending = telemetry.report('startup', { code: error.code });
  console.error('Échec du démarrage :', error);
  try {
    dialog.showErrorBox('Orbilume : démarrage impossible',
      'Vérifiez que le dossier de données est accessible en écriture.\n\n' + error.message);
  } finally {
    await sending;
    app.exit(1);
  }
}
async function createWindow() {
  window = new BrowserWindow({ width: 1390, height: 930, minWidth: 900, minHeight: 680, backgroundColor: '#0d1118', title: 'Orbilume', icon: path.join(__dirname, '../assets/icon.png'), show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') reportError('renderer');
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('close', event => {
    if (sessions.busy && !closing) {
      event.preventDefault(); closing = true;
      sessions.shutdown().finally(() => { window.destroy(); app.quit(); });
    }
  });
  const created = window;
  await created.loadFile(entry);
  if (!created.isDestroyed()) created.show();
}
// Les profils temporaires peuvent activer le verrou pour vérifier le deuxième lancement.
const useInstanceLock = !process.env.COMET_STUDIO_TEST_DATA || process.env.COMET_TEST_INSTANCE_LOCK === '1';
if (useInstanceLock && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    if (window.isVisible()) window.focus();
  });
  app.whenReady().then(async () => {
    const directory = app.getPath('userData');
    settings = readSettings(directory);
    telemetry.setEnabled(settings.telemetryEnabled);
    sessions = new Sessions(directory, (filename, options) => utilityProcess.fork(filename, [], { ...options, stdio: 'pipe', serviceName: 'Comet Automation' }), reportError);
    const updateConfig = path.join(process.resourcesPath || '', 'app-update.yml');
    const automaticInstall = process.platform === 'win32';
    updates = createUpdates({
      currentVersion: app.getVersion(),
      enabled: app.isPackaged && !process.env.COMET_STUDIO_TEST_DATA &&
        (process.platform !== 'linux' || Boolean(process.env.APPIMAGE)) &&
        fs.existsSync(updateConfig),
      hasAccess: () => {
        if (process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim()) return true;
        const config = fs.readFileSync(updateConfig, 'utf8');
        return !(/^provider: github\s*$/m.test(config) && /^private: true\s*$/m.test(config));
      },
      loadUpdater: () => require('electron-updater').autoUpdater,
      canInstall: () => Boolean(window && !window.isDestroyed()) && !sessions.busy &&
        !openingBrowser && !preparingSessionBrowser && !fileDialogs && !closing,
      notify: state => { if (state === 'error') reportError('update'); if (window && !window.isDestroyed()) window.webContents.send('comet:update', state); }
    });
    sessions.on('change', () => {
      if (window && !window.isDestroyed()) window.webContents.send('comet:change', sessions.state());
      if (automaticInstall && !sessions.busy && updates.state === 'ready') setImmediate(updates.installWhenIdle);
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { label: 'Édition', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'Affichage', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] }
    ]));
    ipcMain.handle('comet:invoke', async (event, action, payload) => {
      try {
        if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(entry).href) throw new Error('Origine non autorisée.');
        let value;
        switch (action) {
          case 'bootstrap': value = { version: app.getVersion(), telemetryAvailable: telemetry.available, updateState: updates.state, platform: process.platform, settings, adapters: listAdapters(), ...sessions.state(), history: sessions.history(), dataDirectory: directory }; break;
          case 'checkUpdates': value = await updates.check(); break;
          case 'installUpdate': updates.install(); break;
          case 'credentials': value=credentialStatus(directory);break;
          case 'saveCredentials': if(sessions.busy)throw new Error('Terminez la session avant de modifier les comptes.');value=saveCredentials(directory,payload);break;
          case 'deleteCredentials': if(sessions.busy)throw new Error('Terminez la session avant de supprimer un compte.');value=deleteCredentials(directory,payload?.provider);break;
          case 'settings': if (sessions.busy) throw new Error('Terminez la session avant de modifier les réglages.'); value = settings = saveSettings(directory, { ...payload, telemetryEnabled: settings.telemetryEnabled }); break;
          case 'telemetryEnabled':
            if (typeof payload !== 'boolean' || (payload && !telemetry.available)) throw new Error('Signalement indisponible.');
            settings = saveSettings(directory, { ...settings, telemetryEnabled: payload });
            telemetry.setEnabled(payload);
            value = payload;
            break;
          case 'diagnose': value = await diagnose(settings); break;
          case 'openBrowser':
            if (updates.state === 'installing') throw new Error('Une mise à jour est en cours d’installation.');
            if (sessions.busy || openingBrowser || preparingSessionBrowser) throw new Error('Une connexion au navigateur est déjà en cours.');
            openingBrowser = true;
            try { value = await openBrowser(settings,payload?.adapterId); }
            catch (error) { reportError('browser', { adapter: payload?.adapterId, code: error.code }); throw error; }
            finally { openingBrowser = false; }
            break;
          case 'browse': {
            if (!['executable', 'userDataDir', 'gofmt'].includes(payload?.kind)) throw new Error('Sélection invalide.');
            const result = await showFileDialog('showOpenDialog', { title: payload.kind === 'userDataDir' ? 'Choisir un profil de navigateur' : 'Choisir un exécutable', properties: payload.kind === 'userDataDir' ? ['openDirectory'] : ['openFile', 'treatPackageAsDirectory'] });
            value = result.canceled ? null : result.filePaths[0]; break;
          }
          case 'start': {
            if (updates.state === 'installing') throw new Error('Une mise à jour est en cours d’installation.');
            if (openingBrowser) throw new Error('Attendez la connexion au navigateur.');
            const adapterId = payload?.adapterId;
            if (['yquest', 'seven', 'voltaire'].includes(adapterId)) {
              preparingSessionBrowser ??= openBrowser(payload.settings, adapterId, { background: true }).finally(() => { preparingSessionBrowser = null; });
              try { await preparingSessionBrowser; }
              catch (error) { reportError('browser', { adapter: adapterId, code: error.code }); throw error; }
            }
            if (closing || window.isDestroyed() || updates.state === 'installing') throw new Error('Orbilume est en cours de fermeture.');
            value = sessions.start(adapterId, payload?.settings);
            break;
          }
          case 'command': value = sessions.command(payload?.action, payload?.payload); break;
          case 'history': value = sessions.history(); break;
          case 'report': value = sessions.read(payload?.id); break;
          case 'export': {
            const report = sessions.read(payload?.id);
            const result = await showFileDialog('showSaveDialog', { title: 'Exporter le rapport', defaultPath: `Comet-session-${report.id.slice(0, 8)}.json`, filters: [{ name: 'Rapport JSON', extensions: ['json'] }] });
            if (!result.canceled) fs.writeFileSync(result.filePath, JSON.stringify(report, null, 2) + '\n');
            value = !result.canceled; break;
          }
          case 'openData': { const error = await shell.openPath(directory); if (error) throw new Error(error); value = true; break; }
          default: throw new Error('Action inconnue.');
        }
        return { ok: true, value };
      } catch (error) { return { ok: false, error: error.message }; }
    });
    await createWindow();
    if (updates.state !== 'disabled') {
      const checkForRelease = async () => {
        await updates.check();
        if (automaticInstall) updates.installWhenIdle();
      };
      setTimeout(checkForRelease, 5000).unref();
      setInterval(checkForRelease, automaticInstall ? 5 * 60 * 1000 : 4 * 60 * 60 * 1000).unref();
    }
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow().catch(startupFailed); });
  }).catch(startupFailed);
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  if (sessions?.busy && !closing) { event.preventDefault(); closing = true; sessions.shutdown().finally(() => app.quit()); }
});
