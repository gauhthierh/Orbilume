'use strict';

function retryDelay(value, now = Date.now()) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) return Math.max(0, Number(value) * 1000);
  const date = typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
  return Number.isFinite(date) ? Math.max(0, date - now) : 60000;
}

// Réservé aux lectures : ne jamais envelopper un clic Participer, une édition
// ou une soumission, qui ne doivent pas être rejoués automatiquement.
async function withReadOnlyRetry(page, read, { diagnostics = {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now, progress = message => console.error(message), maxWaitMs = 300000, signal } = {}) {
  diagnostics.attempts = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('Lecture arrêtée.'), { code: 'USER_CANCELLED' });
    let blocked;
    const observe = response => {
      if (response.status() !== 429 || !/^https:\/\/(?:vimtails\.com\/track-api\/api\/|ynov\.vimtails\.fr\/api\/)/.test(response.url())) return;
      const delay = retryDelay(response.headers()['retry-after'], now());
      const retryAt = now() + delay;
      if (!blocked || retryAt > blocked.retryAt) blocked = { status: 429, url: new URL(response.url()).pathname, retryAt, delay };
    };
    page.on?.('response', observe);
    let error;
    try {
      const result = await read();
      diagnostics.attempts.push({ number: attempt + 1, success: true });
      return result;
    } catch (failure) { error = failure; }
    finally { page.off?.('response', observe); }
    // A login may have happened while restoring the catalog. Its failure is
    // never a retriable read, even when the same request produced HTTP 429.
    if (!blocked || signal?.aborted || error.code === 'USER_CANCELLED' ||
      typeof error.code==='string'&&error.code.startsWith('AUTH_') || page.isClosed?.()) throw error;
    diagnostics.attempts.push({ number: attempt + 1, success: false, ...blocked });
    if (attempt === 2 || blocked.delay > maxWaitMs) {
      throw Object.assign(new Error('YQuest limite temporairement les requêtes (HTTP 429). Réessayez après ' + new Date(blocked.retryAt).toISOString() + '. Aucun exercice n’a été rejoué.'),
        { code: 'YQUEST_RATE_LIMITED', retryAt: blocked.retryAt, cause: error });
    }
    progress(`YQuest limite les chargements (429). Attente de ${Math.ceil(Math.max(0, blocked.retryAt - now()) / 1000)} secondes avant une nouvelle lecture…`);
    while (now() < blocked.retryAt) {
      if (signal?.aborted) throw Object.assign(new Error('Lecture arrêtée.'), { code: 'USER_CANCELLED' });
      if (page.isClosed?.()) throw Object.assign(new Error('Lecture arrêtée : la connexion à Comet a été fermée.'), { code: 'COMET_CONNECTION_LOST' });
      await wait(Math.min(500, blocked.retryAt - now()));
    }
  }
}
function watchRateLimits(page, diagnostics, { now = Date.now } = {}) {
  diagnostics.rateLimits = [];
  const observe = response => {
    if (response.status() !== 429 || !/^https:\/\/(?:vimtails\.com\/track-api\/api\/|ynov\.vimtails\.fr\/api\/)/.test(response.url())) return;
    diagnostics.rateLimits.push({ status:429, path:new URL(response.url()).pathname,
      detectedAt:new Date(now()).toISOString(), retryAt:now()+retryDelay(response.headers()['retry-after'],now()) });
  };
  page.on?.('response',observe);
  return {
    check() {
      const last = diagnostics.rateLimits.at(-1);
      // Une action interrompue par un 429 n'est pas rejouée, même si son délai
      // expire pendant une attente de la page. Une nouvelle session est requise.
      if (last) throw Object.assign(new Error('YQuest limite temporairement les requêtes (HTTP 429). La session s’arrête avant toute nouvelle action. Reprise possible après ' + new Date(last.retryAt).toISOString() + '.'),
        {code:'YQUEST_RATE_LIMITED',retryAt:last.retryAt});
    },
    stop() {page.off?.('response',observe);}
  };
}
module.exports = { retryDelay, withReadOnlyRetry, watchRateLimits };
