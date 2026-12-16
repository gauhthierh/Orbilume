'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { normalizeCDPUrl } = require('./connection.cjs');
const DEFAULTS = Object.freeze({ cdpUrl: 'http://127.0.0.1:9222', executable: '', userDataDir: '', gofmt: '', assistantMode: 'auto', startMode: 'resume', maxUnits: 1, durationMinutes: 0, learningDelayMin: 1000, learningDelayMax: 2000, learningAutoNext: true, telemetryEnabled: true });
function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Réglages invalides.');
  const value = { ...DEFAULTS };
  for (const key of ['cdpUrl', 'executable', 'userDataDir', 'gofmt']) {
    const v = input[key] ?? DEFAULTS[key];
    if (typeof v !== 'string' || v.length > 4096 || /[\0\r\n]/.test(v)) throw new Error(`Valeur invalide : ${key}`);
    value[key] = v.trim();
  }
  value.cdpUrl = normalizeCDPUrl(value.cdpUrl);
  if (!['auto', 'manual'].includes(input.assistantMode ?? 'auto')) throw new Error('Mode Assistant invalide.');
  if (!['resume', 'choose', 'all', 'afk'].includes(input.startMode ?? 'resume')) throw new Error('Mode de démarrage invalide.');
  value.assistantMode = input.assistantMode ?? 'auto';
  value.startMode = input.startMode ?? 'resume';
  value.maxUnits = input.maxUnits ?? 1;
  if (!Number.isInteger(value.maxUnits) || value.maxUnits < 0 || value.maxUnits > 1000) throw new Error('Choisissez entre 1 et 1000 activités, ou 0 pour continuer sans limite.');
  value.durationMinutes = input.durationMinutes ?? DEFAULTS.durationMinutes;
  if (!Number.isInteger(value.durationMinutes) || value.durationMinutes < 0 || value.durationMinutes > 1440) {
    throw new Error('Choisissez une durée comprise entre 1 et 1 440 minutes, ou 0 pour désactiver la minuterie.');
  }
  for (const key of ['learningDelayMin', 'learningDelayMax']) {
    value[key] = input[key] ?? DEFAULTS[key];
    if (!Number.isInteger(value[key]) || value[key] < 250 || value[key] > 60000) throw new Error('Les délais doivent être compris entre 250 et 60 000 ms.');
  }
  if (value.learningDelayMax < value.learningDelayMin) throw new Error('Le délai maximum doit dépasser ou égaler le minimum.');
  value.learningAutoNext = input.learningAutoNext ?? DEFAULTS.learningAutoNext;
  if (typeof value.learningAutoNext !== 'boolean') throw new Error('Option de progression invalide.');
  value.telemetryEnabled = input.telemetryEnabled === undefined || input.telemetryEnabled === true;
  return value;
}
function readSettings(directory) {
  try { return validateSettings(JSON.parse(fs.readFileSync(path.join(directory, 'settings.json'), 'utf8'))); }
  catch (error) { return { ...DEFAULTS, telemetryEnabled: error.code === 'ENOENT' && DEFAULTS.telemetryEnabled }; }
}
function writeJSON(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temp = filename + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, filename);
}
function saveSettings(directory, input) {
  const value = validateSettings(input);
  writeJSON(path.join(directory, 'settings.json'), value);
  return value;
}
module.exports = { DEFAULTS, validateSettings, readSettings, saveSettings, writeJSON };
