'use strict';
const path = require('node:path');

function invalidAddress(message = 'Adresse CDP invalide. Utilisez une adresse locale simple, par exemple http://127.0.0.1:9222.') {
  return Object.assign(new Error(message), { code: 'INVALID_CDP_URL' });
}

function canonicalEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw invalidAddress(); }
  if (!['http:', 'ws:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username || url.password || url.hash || url.search || url.port === '0') {
    throw invalidAddress();
  }
  if (url.protocol === 'http:' && url.pathname !== '/') throw invalidAddress();
  return url.protocol === 'http:' ? url.origin : url.href;
}

function normalizeCDPUrl(input) {
  if (typeof input !== 'string' || input.length > 4096 || /[\0\r\n]/.test(input)) throw invalidAddress();
  const value = input.trim();
  try { return canonicalEndpoint(value); } catch (error) {
    // Un copier-coller depuis un rapport peut imbriquer plusieurs liens Markdown.
    // On n'accepte la réparation que si toutes les URL désignent le même endpoint local.
    if (!/[\[\]`<>]/.test(value)) throw error;
    const urls = value.match(/(?:https?|wss?):\/\/(?:\[[0-9a-f:.]+\](?::[0-9]+)?|[^\s()[\]<>"'`\\/]+)(?:\/[^\s()[\]<>"'`\\]*)?/gi) || [];
    if (!urls.length) throw error;
    const candidates = new Set(urls.map(canonicalEndpoint));
    if (candidates.size !== 1) throw invalidAddress('Plusieurs adresses CDP différentes sont présentes. Saisissez une seule adresse locale.');
    return [...candidates][0];
  }
}

function cometExecutablePath(value, platform = process.platform) {
  if (typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value)) {
    throw new Error('Chemin de Comet invalide.');
  }
  const executable = value.trim();
  return platform === 'darwin' && /\.app\/?$/i.test(executable)
    ? path.posix.join(executable, 'Contents', 'MacOS', 'Comet') : executable;
}

module.exports = { normalizeCDPUrl, cometExecutablePath };
