'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { findCometExecutable, isCDPReady, ensureCometRunning, readCometProcessState } = require('../startup');
const { validateSettings } = require('./settings.cjs');
async function diagnose(input) {
  const settings = validateSettings(input);
  let executable;
  let browserMessage = '';
  try { executable = findCometExecutable({ env: { ...process.env, COMET_EXECUTABLE: settings.executable || undefined } }); } catch (error) { browserMessage = error.message; }
  const cdp = await isCDPReady(settings.cdpUrl);
  const state = !cdp ? await readCometProcessState() : { running: true };
  const connectionMessage = cdp ? 'Le navigateur répond sur ' + settings.cdpUrl + '.'
    : state.running
      ? (process.platform === 'darwin' ? 'Quittez entièrement Comet avec ⌘Q.' : 'Quittez entièrement Comet depuis son menu.') + ' Utilisez ensuite « Ouvrir / connecter Comet ».'
      : 'Utilisez « Ouvrir / connecter Comet » dans Bien démarrer.';
  let gofmt = false;
  try {
    const { stderr, stdout } = await promisify(execFile)(settings.gofmt || 'gofmt', ['-h'], { timeout: 3000, windowsHide: true });
    gofmt = /gofmt|usage/i.test(stdout + stderr);
  } catch (error) { gofmt = error.code === 2 && /gofmt|usage/i.test((error.stderr || '') + (error.stdout || '')); }
  return { platform: process.platform, cdp, cdpUrl: settings.cdpUrl, connectionMessage, executable: executable || null, browserMessage, gofmt, assistant: ['win32', 'darwin'].includes(process.platform) && settings.assistantMode === 'auto' ? 'auto' : 'manual' };
}
async function openBrowser(input, adapterId='yquest', {background = false} = {}) {
  const settings = validateSettings(input);
  const homes={yquest:'https://ynov.vimtails.fr/home/dashboard',seven:'https://user.7speaking.com/home',voltaire:'https://compte.groupe-voltaire.fr/'};
  if(!Object.hasOwn(homes,adapterId))throw new Error('Choisissez un site avant d’ouvrir Comet.');
  const report = {};
  await ensureCometRunning(report, { cdpUrl: settings.cdpUrl, executable: settings.executable || undefined,
    startUrl:homes[adapterId], background,
    userDataDir: settings.userDataDir || undefined,
    env: { ...process.env, COMET_EXECUTABLE: settings.executable || undefined, COMET_USER_DATA_DIR: settings.userDataDir || undefined } });
  return report.startup;
}
module.exports = { diagnose, openBrowser };
