'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readSettings, saveSettings } = require('../app/settings.cjs');
const { createTelemetry, parseSentryDsn } = require('../app/telemetry.cjs');

const dsn = 'https://0123456789abcdef0123456789abcdef@o123.ingest.de.sentry.io/456';
const response = status => new Response(null, { status, headers: { 'Retry-After': '5' } });

test('signalement actif par défaut, désactivation conservée et profil illisible traité sans envoi', t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbilume-settings-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  assert.equal(readSettings(profile).telemetryEnabled, true);
  fs.writeFileSync(path.join(profile, 'settings.json'), '{}');
  assert.equal(readSettings(profile).telemetryEnabled, true);
  saveSettings(profile, { telemetryEnabled: false });
  assert.equal(readSettings(profile).telemetryEnabled, false);
  fs.writeFileSync(path.join(profile, 'settings.json'), '{');
  assert.equal(readSettings(profile).telemetryEnabled, false);
});

test('la destination doit être un DSN public Sentry sans mot de passe', () => {
  assert.deepEqual(parseSentryDsn(dsn), { dsn, endpoint: 'https://o123.ingest.de.sentry.io/api/456/envelope/' });
  for (const invalid of [null, 'sntryh-example', dsn.replace('https', 'http'),
    dsn.replace('sentry.io', 'sentry.io.example.org'), dsn.replace('@', ':secret@'), dsn + '?q=1']) {
    assert.equal(parseSentryDsn(invalid), null);
  }
});

test('la requête contient uniquement les valeurs prédéfinies et ignore les erreurs après désactivation', async () => {
  const calls = [];
  const telemetry = createTelemetry({ dsn, version: '0.9.6', platform: 'win32',
    request: async (...args) => { calls.push(args); return response(200); } });
  const privateData = 'secret@example.org C:/Users/Example/private https://example.org/token';
  const details = { adapter: 'voltaire', phase: privateData, message: 'Tableau Voltaire non reconnu ' + privateData,
    code: privateData, report: privateData, stack: privateData };
  await telemetry.report('session', details);
  telemetry.setEnabled(true);
  await telemetry.report(privateData, details);
  await telemetry.report('session', details);
  telemetry.setEnabled(false);
  await telemetry.report('session', details);
  assert.equal(calls.length, 1);
  const [endpoint, request] = calls[0];
  const [header, item, event] = request.body.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(endpoint, parseSentryDsn(dsn).endpoint);
  assert.equal(request.credentials, 'omit');
  assert.equal(request.redirect, 'error');
  assert.equal(header.event_id, event.event_id);
  assert.equal(item.type, 'event');
  assert.deepEqual(Object.keys(event).sort(), ['environment', 'event_id', 'fingerprint', 'level', 'logentry', 'platform', 'release', 'tags', 'timestamp']);
  assert.equal(event.environment, 'production');
  assert.equal(event.release, 'orbilume@0.9.6');
  assert.deepEqual(event.tags, { os: 'win32', source: 'session', integration: 'voltaire', phase: 'none', category: 'voltaire-board' });
  assert.ok(!request.body.includes('secret@example.org'));
  assert.ok(!request.body.includes('C:/Users/'));
  assert.ok(!request.body.includes('example.org'));
});

test('la désactivation annule les envois en cours et un HTTP 429 suspend les suivants', async () => {
  let signal;
  const telemetry = createTelemetry({ dsn, version: '0.9.6', request: async (_url, request) => {
    signal = request.signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  telemetry.setEnabled(true);
  const pending = telemetry.report('renderer');
  telemetry.setEnabled(false);
  await pending;
  assert.ok(signal.aborted);

  let calls = 0;
  const limited = createTelemetry({ dsn, version: '0.9.6', request: async () => { calls++; return response(429); } });
  limited.setEnabled(true);
  await limited.report('session');
  await limited.report('session');
  assert.equal(calls, 1);
});
