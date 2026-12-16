'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { selectCourseFromEvents, listAvailableCourses } = require('./startup');
const { ensureAuthenticated } = require('./app/authentication.cjs');
const { getCredentials } = require('./app/credentials.cjs');
const { connectFixtureBrowser } = require('./tests/browser-fixture.cjs');

test('browser startup flow: new enrollment with Facile and existing enrollments', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.route('https://ynov.vimtails.fr/**', async route => {
      const url = new URL(route.request().url());
      let html = '<a href="/home/events">Parcours</a><h1>Parcours de test</h1><button>Continuer</button>';
      if (url.pathname === '/home/events') html = `
        <article class="ev"><a class="ev-link" href="/events/test-new">Nouveau Go</a>
          <span class="ev-level">Débutant</span>
          <button class="ev-cta" onclick="document.querySelector('[role=dialog]').style.display='block'">Participer</button></article>
        <article class="ev" data-state="joined"><a class="ev-link" href="/events/test-existing">Go existant</a>
          <div id="existing-action"></div>
          <button class="ev-leave" onclick="throw Error('Ne jamais désinscrire')">Se désinscrire</button></article>
        <article class="ev" data-state="joined"><a class="ev-link" href="/events/test-start">Go rejoint sans progression</a>
          <a class="ev-cta" href="/events/test-start">Commencer</a></article>
        <article class="ev" data-state="locked"><a class="ev-link" href="/events/locked">Verrouillé</a></article>
        <script>
          // La carte apparaît avant la fin du chargement de l'inscription.
          setTimeout(() => {
            document.querySelector('#existing-action').innerHTML =
              '<a class="ev-cta" href="/events/test-existing"><span>Continuer</span></a>';
          }, 800);
        </script>
        <div role="dialog" style="display:none"><h2>Choisir la difficulté</h2>
          <button onclick="this.dataset.selected='true'">Facile</button>
          <button onclick="if(document.querySelector('[data-selected]'))location.href='/events/test-new';else throw Error('Facile non sélectionné')">Participer</button>
        </div>`;
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<a href="/auth/logout">Déconnexion</a>${html}` });
    });
    const newReport = {};
    await selectCourseFromEvents(page, newReport, { choose: async courses => {
      assert.equal(courses.length, 3);
      return courses[0];
    } });
    assert.equal(newReport.selection.title, 'Nouveau Go');
    assert.equal(newReport.selection.difficulty.selected, 'Facile');
    assert.match(page.url(), /\/events\/test-new$/);

    const existingReport = {};
    await selectCourseFromEvents(page, existingReport, { choose: async courses => {
      assert.equal(courses.length, 3, 'Les modules inscrits avec Continuer et Commencer doivent être présents');
      return courses[1];
    } });
    assert.equal(existingReport.selection.action, 'Continuer');
    assert.equal(existingReport.selection.difficulty.detected, false);
    assert.match(page.url(), /\/events\/test-existing$/);

    const startReport = {};
    await selectCourseFromEvents(page, startReport, { choose: async courses => {
      assert.equal(courses[2].joined, true);
      return courses[2];
    } });
    assert.equal(startReport.selection.action, 'Commencer');
    assert.match(page.url(), /\/events\/test-start$/);

    const visited = new Set();
    const automatic = {};
    for (const href of ['/events/test-existing', '/events/test-start']) {
      const course = await selectCourseFromEvents(page, automatic, { visited });
      assert.equal(course.href, href);
      assert.equal(new URL(page.url()).pathname, href);
    }
    assert.deepEqual([...visited], ['/events/test-existing', '/events/test-start']);
    assert.equal(await selectCourseFromEvents(page, automatic, { visited }), null);
    assert.equal(automatic.selection.status, 'catalog-exhausted');

  } finally {
    if (page) await page.close();
    await browser.close();
  }
});

test('YQuest catalogue runs joined courses in its own tab and leaves the other integrations open', async () => {
  const { createRequire } = require('node:module');
  const vm = require('node:vm');
  const fs = require('node:fs');
  const browser = await connectFixtureBrowser();
  try {
    const context = browser.contexts()[0];
    const visits = new Set();
    await context.route('https://ynov.vimtails.fr/**', async route => {
      const pathname = new URL(route.request().url()).pathname;
      visits.add(pathname);
      let body = '<a href="/home/events">Parcours</a>';
      if (pathname === '/home/events') body = [
        ['available', 'Participer', ''], ['completed-one', 'Continuer', 'joined'],
        ['manual', 'Continuer', 'joined'], ['completed-two', 'Commencer', 'joined']
      ].map(([id, action, state]) => '<article class="ev" data-state="' + state + '"><a class="ev-link" href="/events/' + id + '">' + id + '</a><a class="ev-cta" href="/events/' + id + '">' + action + '</a></article>').join('');
      if (pathname.startsWith('/events/completed-')) body = '<h1>Modules du parcours</h1><p>Ma progression 100 %</p>';
      if (pathname === '/events/manual') body = '<app-mini-game-player></app-mini-game-player>';
      await route.fulfill({ contentType: 'text/html', body });
    });
    const personal = await context.newPage();
    await personal.goto('https://ynov.vimtails.fr/personal');
    const seven = await context.newPage();
    await seven.goto('https://user.7speaking.com/document/11622');
    const voltaire = await context.newPage();
    await voltaire.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    const previousPages = new Set(context.pages());
    const personalUrls = [personal.url(), seven.url(), voltaire.url()];
    const filename = require.resolve('./script');
    const load = createRequire(filename);
    const session = {
      async send(command, options) {
        assert.equal(command, 'Target.createTarget');
        assert.equal(options.background, true);
        assert.equal(options.focus, false);
        const tab = await context.newPage();
        await tab.goto(options.url);
        return { targetId: 'fixture-tab' };
      },
      async detach() {}
    };
    const connection = { contexts: () => [context], close: async () => {}, newBrowserCDPSession: async () => session };
    const sandbox = vm.createContext({ module: { exports: {} }, __dirname, console, URL, setTimeout, clearTimeout,
      process: { env: {}, platform: process.platform },
      require: name => name === 'playwright' ? {chromium:{connectOverCDP:async()=>connection}} :
        name === './startup' ? { ...load(name), ensureCometRunning: async () => {} } :
        name === 'node:fs' ? { writeFileSync() {}, mkdirSync() {} } : load(name)
    });
    vm.runInContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
    const result = await sandbox.module.exports.main({settings:{startMode:'all'}, quiet:true});
    assert.equal(result.status, 'success', result.error);
    assert.equal(result.stopReason, 'catalog-exhausted');
    assert.deepEqual(JSON.parse(JSON.stringify(result.activities.map(({title,status})=>[title,status]))),
      [['completed-one','completed'],['manual','skipped'],['completed-two','completed']]);
    assert.equal(visits.has('/events/available'), false);
    assert.deepEqual(new Set(context.pages()), previousPages);
    assert.deepEqual([personal.url(), seven.url(), voltaire.url()], personalUrls);
  } finally { await browser.close(); }
});

// COMET_TEST_LIVE_CATALOG=1 permet de vérifier un catalogue réel en lecture seule.
test('live YQuest catalog lists the courses available to the authenticated account', {
  skip: (process.env.COMET_OFFLINE_TESTS === '1' || process.env.COMET_TEST_LIVE_CATALOG !== '1') && 'Vérification réelle à activer explicitement.'
}, async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222', {noDefaults:true,timeout:10000});
  let page;
  const catalog = 'https://ynov.vimtails.fr/home/events';
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto(catalog,{waitUntil:'domcontentloaded',timeout:20000});
    const credentialsFile = process.env.COMET_TEST_LIVE_CREDENTIALS_FILE;
    const credentials = credentialsFile ? getCredentials(credentialsFile, 'yquest') : undefined;
    const authentication = await ensureAuthenticated(page, 'yquest', { credentials });
    if (/\/auth\/login(?:\/|$)/.test(new URL(page.url()).pathname)) {
      throw new Error('Une session YQuest connectée est nécessaire pour lire le catalogue réel.');
    }
    if (new URL(page.url()).pathname !== '/home/events') {
      await page.goto(catalog,{waitUntil:'domcontentloaded',timeout:20000});
    }
    const courses = await listAvailableCourses(page);
    assert.ok(courses.length > 0, 'Le compte doit avoir au moins un parcours accessible.');
    for (const course of courses) {
      assert.ok(course.available && course.title);
      assert.match(course.action,/^(?:Participer|Continuer|Commencer)$/i);
      assert.equal(new URL(course.href,catalog).origin,new URL(catalog).origin);
    }
    console.log(`Catalogue YQuest : ${courses.length} parcours accessibles, connexion ${authentication.status}.`);
  } finally {
    await page?.close();
    await browser.close();
  }
});
