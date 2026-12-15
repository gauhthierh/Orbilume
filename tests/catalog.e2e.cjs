'use strict';
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listAvailableCourses, selectCourseFromEvents } = require('../startup');

// Vrai navigateur Electron, pages simulées : aucune inscription réelle modifiée.
(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'comet-catalog-'));
  let app;
  try {
    app = await electron.launch({
      args: [...(process.env.COMET_TEST_NO_SANDBOX ? ['--no-sandbox'] : []), path.resolve(__dirname, '..')],
      env: { ...process.env, COMET_STUDIO_TEST_DATA: data }, timeout: 30000
    });
    const mainPage = await app.firstWindow();
    await mainPage.waitForFunction(() => document.querySelector('#start') && !document.querySelector('#start').disabled);
    // La fenêtre Studio protège sa navigation externe. Les pages YQuest simulées
    // utilisent une seconde fenêtre isolée sans modifier cette protection.
    const opened = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }) => {
      const fixture = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
      void fixture.loadURL('about:blank');
    });
    const page = await opened;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const body = url.pathname === '/home/events' ? `
        <article class="ev"><a class="ev-link" href="/events/new">Nouveau</a>
          <button class="ev-cta" onclick="location.href='/events/new'">Participer</button></article>
        <article class="ev" data-state="joined"><a class="ev-link" href="/events/joined">En cours</a>
          <span id="delayed"></span></article>
        <article class="ev"><a class="ev-link" href="/events/completed">Terminé</a>
          <button class="ev-cta">Déjà terminé</button></article>
        <article class="ev" data-state="locked"><a class="ev-link" href="/events/locked">Verrouillé</a></article>
        <script>setTimeout(() => document.querySelector('#delayed').innerHTML =
          '<a class="ev-cta" href="/events/joined">Continuer</a>', 800);</script>
      ` : '<h1>Parcours de test</h1>';
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    const report = {};
    await selectCourseFromEvents(page, report, { choose: async courses => {
      assert.deepEqual(courses.map(course => course.title), ['Nouveau', 'En cours']);
      assert.equal(courses[1].joined, true);
      return courses[1];
    } });
    assert.equal(report.selection.status, 'opened');
    assert.equal(report.selection.catalog.partial, false);
    assert.equal(report.selection.catalog.excluded.length, 2);
    assert.match(page.url(), /\/events\/joined$/);

    await page.goto('https://ynov.vimtails.fr/home/events');
    await page.evaluate(() => {
      const card = document.createElement('article');
      card.className = 'ev';
      card.innerHTML = '<a class="ev-link" href="/events/pending">Toujours en attente</a>';
      document.body.appendChild(card);
    });
    const partial = {};
    const courses = await listAvailableCourses(page, { timeoutMs: 1600, diagnostics: partial });
    assert.deepEqual(courses.map(course => course.title), ['Nouveau', 'En cours']);
    assert.equal(partial.partial, true);
    assert.equal(partial.totalCards, 5);
    assert.equal(partial.excluded.some(card => card.title === 'Toujours en attente'), true);
    console.log('PASS: delayed enrolled course, unknown CTA, locked card, incomplete card fallback and course selection through the real browser.');
  } finally {
    await app?.close().catch(() => {});
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
