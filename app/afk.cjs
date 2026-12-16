'use strict';

const { chromium } = require('playwright');
const { setTimeout: delay } = require('node:timers/promises');
const { ensureCometRunning } = require('../startup');
const { AUTH_SITES, readAuthState, trustedUrl } = require('./authentication.cjs');
const { openBackgroundPage } = require('./background-page.cjs');

async function keepPageOpen(page, provider, { checkpoint, signal, onProgress }, report, wait = delay) {
  const { home, name } = AUTH_SITES[provider];
  let waitingForLogin = false;
  let navigate = true;
  for (;;) {
    await checkpoint();
    signal?.throwIfAborted();
    if (navigate) {
      const response = await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 10000 });
      if (response?.status() >= 400) throw new Error('Page indisponible (HTTP ' + response.status() + ').');
    }
    const current = page.url();
    if (!trustedUrl(current, provider) && !trustedUrl(current, provider, { login: true, microsoft: true })) {
      throw new Error('Le site a ouvert une page extérieure. Session AFK arrêtée.');
    }
    const state = await page.evaluate(readAuthState, provider).catch(error => {
      if (/Execution context was destroyed|Cannot find context|because of a navigation/i.test(error.message)) return null;
      throw error;
    });
    if (!state) {
      navigate = false;
      await wait(250, undefined, { signal });
      continue;
    }
    const login = !trustedUrl(current, provider) ||
      /\/(?:auth|login|connexion|sign-in|redirection)(?:\/|$)/i.test(new URL(current).pathname) ||
      ['entry', 'password-mode', 'password', 'sso', 'username-only', 'challenge', 'rejected', 'unsupported'].includes(state.kind) ||
      state.loginRoute;
    if (login) {
      if (!waitingForLogin) onProgress?.({ phase: 'connection', message: 'Connectez-vous à ' + name + ' dans l’onglet AFK. Il reste ouvert.' });
      waitingForLogin = true;
      navigate = false;
      await wait(1000, undefined, { signal });
      continue;
    }
    report.pageVisits++;
    waitingForLogin = false;
    onProgress?.({ phase: 'navigation', message: name + ' reste ouvert en arrière-plan.' });
    await wait(5 * 60 * 1000, undefined, { signal });
    navigate = true;
  }
}

async function runAfk(provider, options) {
  const { settings, signal } = options;
  const report = { provider, mode: 'afk', startedAt: new Date().toISOString(), exercisesCompleted: 0, pageVisits: 0 };
  let browser, page, closing;
  const closePage = () => closing ??= page?.close().catch(() => {});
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
    await closePage();
    await browser?.close().catch(() => {});
    report.finishedAt = new Date().toISOString();
  }
  return report;
}

module.exports = { keepPageOpen, runAfk };
