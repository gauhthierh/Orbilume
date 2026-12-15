'use strict';
const { chromium } = require('playwright');
const { after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { findCometExecutable } = require('../startup');

async function blockFixtureNetwork(context) {
  // Les routes propres à une page restent prioritaires sur ce jeu de données.
  await context.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Fixture locale</title>' }));
}

let sharedBrowser;
function fixtureConnection() {
  if (!sharedBrowser) {
    sharedBrowser = chromium.connectOverCDP('http://127.0.0.1:9222', { noDefaults: true, timeout: 10000 });
  }
  return sharedBrowser;
}

after(async () => {
  const browser = await sharedBrowser?.catch(() => null);
  await browser?.close();
});

async function connectFixtureBrowser() {
  if (process.env.COMET_OFFLINE_TESTS !== '1') {
    // Une connexion par suite évite de rattacher les extensions à chaque test.
    const browser = await fixtureConnection();
    let context;
    try {
      // Même en réutilisant Comet, les données fictives restent isolées du compte.
      context = await browser.newContext({serviceWorkers:'block'});
      await blockFixtureNetwork(context);
      return {
        contexts: () => [context], isConnected: () => browser.isConnected(),
        close: () => context.close()
      };
    } catch (error) {
      await context?.close().catch(() => {});
      throw error;
    }
  }
  // Profil neuf, navigateur sans fenêtre et aucune connexion au profil Comet
  // de l'utilisateur. Les URL des tests sont servies par leurs routes simulées.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'comet-offline-fixture-'));
  let context;
  try {
    const installed = chromium.executablePath();
    const executablePath = process.env.COMET_OFFLINE_BROWSER ||
      (fs.existsSync(installed) ? installed : findCometExecutable());
    context = await chromium.launchPersistentContext(directory, {
      executablePath, headless: true, timeout: 15000, serviceWorkers:'block',
      args: ['--disable-background-networking', '--disable-extensions', '--disable-component-update', '--no-first-run']
    });
    await blockFixtureNetwork(context);
    return {
      contexts: () => [context], isConnected: () => true,
      close: async () => { await context.close(); fs.rmSync(directory, { recursive: true, force: true }); }
    };
  } catch (error) {
    await context?.close().catch(() => {});
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
module.exports = { connectFixtureBrowser };
