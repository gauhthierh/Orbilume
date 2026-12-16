'use strict';

const { chromium } = require('playwright');
const { setTimeout: delay } = require('node:timers/promises');
const { ensureCometRunning } = require('../startup');
const { AUTH_SITES, readAuthState, trustedUrl } = require('./authentication.cjs');
const { openBackgroundPage } = require('./background-page.cjs');

async function keepPageOpen(page, provider, { checkpoint, signal, onProgress }, report, wait = delay) {
  const { home, name } = AUTH_SITES[provider];
  for (;;) {
    await checkpoint();
    const response = await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 10000 });
    if (response?.status() >= 400) throw new Error('Page indisponible (HTTP ' + response.status() + ').');
    if (!trustedUrl(page.url(), provider) || /\/(?:auth|login|connexion|sign-in)(?:\/|$)/i.test(new URL(page.url()).pathname)) {
      throw new Error('Connexion à ' + name + ' requise. Connectez-vous dans Comet puis relancez le mode AFK.');
    }
    const state = await page.evaluate(readAuthState, provider);
    if (['entry', 'password-mode', 'password', 'sso', 'username-only', 'challenge', 'rejected', 'unsupported'].includes(state.kind) || state.loginRoute) {
      throw new Error('Session ' + name + ' expirée ou connexion requise. Reconnectez-vous dans Comet.');
    }
    report.pageVisits++;
    onProgress?.({ phase: 'navigation', message: name + ' reste ouvert en arrière-plan.' });
    await wait(5 * 60 * 1000, undefined, { signal });
  }
}

async function runAfk(provider, options) {
  const { settings, signal } = options;
  const report = { provider, mode: 'afk', startedAt: new Date().toISOString(), exercisesCompleted: 0, pageVisits: 0 };
  let browser, page;
  const closePage = () => { void page?.close().catch(() => {}); };
  try {
    await options.checkpoint();
    await ensureCometRunning(report, { cdpUrl: settings.cdpUrl, executable: settings.executable || undefined,
      userDataDir: settings.userDataDir || undefined, startUrl: AUTH_SITES[provider].home });
    await options.checkpoint();
    browser = await chromium.connectOverCDP(settings.cdpUrl, { noDefaults: true, timeout: 10000 });
    page = await openBackgroundPage(browser, signal);
    signal?.addEventListener('abort', closePage, { once: true });
    const closed = new AbortController();
    page.once('close', () => closed.abort(new Error('L’onglet AFK a été fermé.')));
    const visitSignal = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
    await keepPageOpen(page, provider, { ...options, signal: visitSignal }, report);
  } catch (error) {
    report.status = signal?.aborted ? 'cancelled' : 'error';
    if (!signal?.aborted) report.error = page?.isClosed() ? 'L’onglet AFK a été fermé.' : error.message;
  } finally {
    signal?.removeEventListener('abort', closePage);
    await page?.close().catch(() => {});
    await browser?.close().catch(() => {});
    report.finishedAt = new Date().toISOString();
  }
  return report;
}

module.exports = { keepPageOpen, runAfk };
