'use strict';

function createUpdates({ enabled, loadUpdater, canInstall, notify, hasAccess = () => true, currentVersion }) {
  let state = enabled ? 'idle' : 'disabled';
  let updater;
  const setState = value => { state = value; notify(value); };

  async function check() {
    if (['disabled', 'checking', 'downloading', 'ready', 'installing'].includes(state)) return state;
    setState('checking');
    try {
      if (!hasAccess()) {
        setState('authentication-required');
        return state;
      }
      if (!updater) {
        updater = loadUpdater();
        updater.logger = null;
        updater.autoDownload = false;
        updater.autoInstallOnAppQuit = false;
        updater.allowPrerelease = false;
        updater.allowDowngrade = false;
        updater.on('error', () => {
          if (state === 'installing') setState('error');
        });
      }
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) {
        setState('current');
      } else if (currentVersion?.startsWith('0.') && !/^0\.\d+\.\d+$/.test(result.updateInfo?.version || '')) {
        setState('different-series');
      } else {
        setState('downloading');
        await updater.downloadUpdate();
        setState('ready');
      }
    } catch {
      setState('error');
    }
    return state;
  }

  function install() {
    if (state !== 'ready') throw new Error('Aucune mise à jour prête à installer.');
    if (!canInstall()) throw new Error('Terminez les sessions et les connexions en cours avant de redémarrer.');
    setState('installing');
    try {
      updater.quitAndInstall(true, true);
    } catch (error) {
      setState('ready');
      throw error;
    }
  }

  function installWhenIdle() {
    if (state !== 'ready' || !canInstall()) return;
    try { install(); } catch { /* Leave the update ready for a later attempt. */ }
  }

  return { check, install, installWhenIdle, get state() { return state; } };
}

module.exports = { createUpdates };
