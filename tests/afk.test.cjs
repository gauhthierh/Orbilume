'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { keepPageOpen } = require('../app/afk.cjs');

test('AFK leaves the login tab open and resumes refreshing after manual sign-in', async () => {
  const visits = [], messages = [];
  const report = { pageVisits: 0 };
  let connected = false;
  const page = {
    async goto(url) { visits.push(url); return { status: () => 200 }; },
    url: () => connected ? 'https://user.7speaking.com/home' : 'https://user.7speaking.com/login',
    evaluate: async () => ({ kind: connected ? 'authenticated' : 'password' })
  };
  await assert.rejects(keepPageOpen(page, 'seven', {
    checkpoint: async () => {}, onProgress: event => messages.push(event.phase)
  }, report, async ms => {
    if (!connected) { assert.equal(ms, 1000); connected = true; return; }
    assert.equal(ms, 300000);
    throw new Error('Fin de l’essai');
  }), /Fin de l’essai/);
  assert.deepEqual(visits, ['https://user.7speaking.com/home']);
  assert.deepEqual(messages, ['connection', 'navigation']);
  assert.equal(report.pageVisits, 1);
});

test('AFK stops after an HTTP 429 and never schedules a second visit', async () => {
  const report = { pageVisits: 0 };
  const page = { goto: async () => ({ status: () => 429 }) };
  await assert.rejects(keepPageOpen(page, 'yquest', { checkpoint: async () => {} }, report,
    async () => assert.fail('Unexpected retry')), /429/);
  assert.equal(report.pageVisits, 0);
});
