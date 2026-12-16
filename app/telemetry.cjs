'use strict';

const { randomUUID } = require('node:crypto');

const SOURCES = new Set(['startup', 'session', 'storage', 'renderer', 'update', 'browser', 'interrupted']);
const SITES = new Set(['voltaire', 'seven', 'yquest', 'demo']);
const PHASES = new Set(['connection', 'instructions', 'navigation', 'assistant', 'validation']);
const CODES = new Set([
  'COMET_RESTART_REQUIRED', 'COMET_CONNECTION_LOST', 'COMET_LAUNCH_FAILED',
  'AUTH_SEVEN_SSO_REQUIRED', 'AUTH_INTERACTION_REQUIRED', 'AUTH_UNCONFIRMED', 'AUTH_REJECTED', 'AUTH_FORM_UNSUPPORTED',
  'SEVEN_ACTIVITY_OPEN_UNCONFIRMED', 'SEVEN_ACTIVITY_TARGET_UNREACHABLE', 'TARGET_NOT_REACHABLE',
  'LEARNING_TARGET_CHANGED', 'YQUEST_INTERACTION_UNSUPPORTED', 'YQUEST_VALIDATION_FAILED',
  'ASSISTANT_AUTOMATION_REFUSED', 'ASSISTANT_RESPONSE_TIMEOUT', 'GIT_COMMAND_FAILED', 'GIT_EDIT_INVALID',
  'module-open-unconfirmed', 'worker-exit', 'worker-error'
]);
const MESSAGES = [
  [/tableau voltaire|cartes et leurs colonnes/i, 'voltaire-board'],
  [/courriel.*(?:ambigu|cible|affich)/i, 'voltaire-email'],
  [/\b429\b|limite de requêtes/i, 'rate-limited'],
  [/transition non confirmée|ouverture de l.entraînement n.a pas été confirmée/i, 'transition-unconfirmed'],
  [/connexion requise|session.*expirée|session.*pas connectée/i, 'login-required'],
  [/onglet.*(?:fermé|introuvable)/i, 'tab-unavailable'],
  [/timeout|délai dépassé/i, 'timeout']
];

function parseSentryDsn(input) {
  const url = typeof input === 'string' && input.length <= 250 ? URL.parse(input.trim()) : null;
  if (!url || url.protocol !== 'https:' || url.password || url.port || url.search || url.hash ||
      !/^o\d+\.ingest(?:\.[a-z0-9-]+)?\.sentry\.io$/i.test(url.hostname) ||
      !/^[a-f0-9]{32}$/i.test(url.username) || !/^\/\d+$/.test(url.pathname)) return null;
  return { dsn: url.href, endpoint: new URL('/api' + url.pathname + '/envelope/', url.origin).href };
}

function createTelemetry({ dsn, version, platform = process.platform, verification = false, request = globalThis.fetch }) {
  const destination = parseSentryDsn(dsn);
  const release = /^\d+\.\d+\.\d+$/.test(version) ? version : 'unknown';
  const os = ['win32', 'darwin', 'linux'].includes(platform) ? platform : 'other';
  const inFlight = new Set();
  let optedIn = false;
  let retryAfter = 0;
  let sent = 0;
  let windowStart = Date.now();

  function setEnabled(value) {
    optedIn = value === true;
    if (!optedIn) for (const controller of inFlight) controller.abort();
  }

  async function report(source, { adapter, phase, code, message } = {}) {
    if (!destination || !optedIn || !SOURCES.has(source) || inFlight.size >= 3) return;
    const now = Date.now();
    if (now < retryAfter) return;
    if (now - windowStart >= 60000) {
      sent = 0;
      windowStart = now;
    }
    if (sent >= 12) return;
    sent++;
    const site = SITES.has(adapter) ? adapter : 'none';
    const stage = PHASES.has(phase) ? phase : 'none';
    const category = CODES.has(code) ? code
      : typeof message === 'string' ? MESSAGES.find(([pattern]) => pattern.test(message))?.[1] || 'unknown' : 'unknown';
    const eventId = randomUUID().replaceAll('-', '');
    // Build the payload exclusively from approved values. Error objects and
    // reports can contain paths, browser data, credentials and exercise text.
    const event = {
      event_id: eventId,
      timestamp: new Date(now).toISOString(),
      platform: 'javascript',
      level: 'error',
      logentry: { formatted: 'Orbilume ' + source + ' / ' + site + ' / ' + category },
      release: 'orbilume@' + release,
      environment: verification === true ? 'verification' : 'production',
      tags: { os, source, integration: site, phase: stage, category },
      fingerprint: ['orbilume', source, site, stage, category]
    };
    const envelope = [
      { event_id: eventId, dsn: destination.dsn },
      { type: 'event' },
      event
    ].map(value => JSON.stringify(value)).join('\n') + '\n';
    const controller = new AbortController();
    inFlight.add(controller);
    try {
      const response = await request(destination.endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/x-sentry-envelope' }, body: envelope,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]), redirect: 'error', credentials: 'omit'
      });
      if (response.status === 429) {
        const delay = Number(response.headers.get('Retry-After'));
        retryAfter = Date.now() + (delay > 0 ? Math.min(delay, 3600) : 60) * 1000;
      }
      await response.body?.cancel();
    } catch { /* La connexion de diagnostic ne bloque jamais Orbilume. */ }
    finally { inFlight.delete(controller); }
  }

  return { available: Boolean(destination), report, setEnabled };
}

module.exports = { createTelemetry, parseSentryDsn };
