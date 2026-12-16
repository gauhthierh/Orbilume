'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const invoke = (action, payload) => ipcRenderer.invoke('comet:invoke', action, payload).then(result => {
  if (!result.ok) throw new Error(result.error);
  return result.value;
});
contextBridge.exposeInMainWorld('comet', Object.freeze({
  bootstrap: () => invoke('bootstrap'),
  setTelemetryConsent: enabled => invoke('telemetryEnabled', enabled),
  saveSettings: value => invoke('settings', value),
  credentials: () => invoke('credentials'),
  saveCredentials: value => invoke('saveCredentials',value),
  deleteCredentials: provider => invoke('deleteCredentials',{provider}),
  diagnose: () => invoke('diagnose'),
  openBrowser: adapterId => invoke('openBrowser',{adapterId}),
  browse: kind => invoke('browse', { kind }),
  start: (adapterId, settings) => invoke('start', { adapterId, settings }),
  command: (action, payload) => invoke('command', { action, payload }),
  history: () => invoke('history'),
  report: id => invoke('report', { id }),
  exportReport: id => invoke('export', { id }),
  openData: () => invoke('openData'),
  checkUpdates: () => invoke('checkUpdates'),
  installUpdate: () => invoke('installUpdate'),
  onUpdate: callback => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('comet:update', listener);
    return () => ipcRenderer.removeListener('comet:update', listener);
  },
  onChange: callback => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('comet:change', listener);
    return () => ipcRenderer.removeListener('comet:change', listener);
  }
}));
