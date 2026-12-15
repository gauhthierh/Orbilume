'use strict';

function createUpdates({ enabled, loadUpdater, canInstall, notify }) {
  let state = enabled ? 'idle' : 'disabled';
  let updater;
  const setState = value => { state = value; notify(value); };

  async function check() {
    if (['disabled', 'checking', 'downloading', 'ready', 'installing'].includes(state)) return state;
    setState('checking');
    try {
      if (!updater) {
        updater = loadUpdater();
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

  return { check, install, get state() { return state; } };
}

module.exports = { createUpdates };
