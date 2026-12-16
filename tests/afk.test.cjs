'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { keepPageOpen } = require('../app/afk.cjs');

test('AFK refreshes one home page and stops on a login redirect', async () => {
  const visits = [];
  const report = { pageVisits: 0 };
  const page = {
    async goto(url) { visits.push(url); return { status: () => 200 }; },
    url: () => visits.length < 2 ? visits[0] : 'https://user.7speaking.com/login',
    evaluate: async () => ({ kind: 'authenticated' })
  };
  await assert.rejects(keepPageOpen(page, 'seven', { checkpoint: async () => {} }, report,
    async ms => assert.equal(ms, 300000)), /Connexion à 7Speaking requise/);
  assert.deepEqual(visits, ['https://user.7speaking.com/home', 'https://user.7speaking.com/home']);
  assert.equal(report.pageVisits, 1);
});

test('AFK stops after an HTTP 429 and never schedules a second visit', async () => {
  const report = { pageVisits: 0 };
  const page = { goto: async () => ({ status: () => 429 }) };
  await assert.rejects(keepPageOpen(page, 'yquest', { checkpoint: async () => {} }, report,
    async () => assert.fail('Unexpected retry')), /429/);
  assert.equal(report.pageVisits, 0);
});
