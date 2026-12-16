'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

async function openBackgroundPage(browser, signal) {
  const marker = 'about:blank#orbilume-' + randomUUID();
  const session = await browser.newBrowserCDPSession();
  let targetId;
  try {
    ({ targetId } = await session.send('Target.createTarget', { url: marker, background: true, focus: false }));
    const deadline = Date.now() + 5000;
    do {
      signal?.throwIfAborted();
      const page = browser.contexts().flatMap(context => context.pages()).find(tab => tab.url() === marker);
      if (page) return page;
      await delay(50, undefined, { signal });
    } while (Date.now() < deadline);
    throw new Error('Onglet Orbilume introuvable.');
  } catch (error) {
    if (targetId) await session.send('Target.closeTarget', { targetId }).catch(() => {});
    throw error;
  } finally {
    await session.detach().catch(() => {});
  }
}

module.exports = { openBackgroundPage };
