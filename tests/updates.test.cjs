'use strict';
const { EventEmitter } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUpdates } = require('../app/updates.cjs');

test('development and offline tests never load the updater', async () => {
  const updates = createUpdates({ enabled: false, loadUpdater: () => assert.fail('Unexpected updater') });
  assert.equal(await updates.check(), 'disabled');
});

test('an available release downloads once and only installs after sessions finish', async () => {
  const states = [];
  let busy = true;
  let downloads = 0;
  let installs = 0;
  let completeCheck;
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates: () => new Promise(resolve => { completeCheck = resolve; }),
    async downloadUpdate() { downloads++; },
    quitAndInstall() { installs++; }
  });
  const updates = createUpdates({ enabled: true, loadUpdater: () => updater, canInstall: () => !busy, notify: state => states.push(state) });
  const pending = updates.check();
  assert.equal(await updates.check(), 'checking');
  completeCheck({ isUpdateAvailable: true });
  assert.equal(await pending, 'ready');
  assert.equal(downloads, 1);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.throws(() => updates.install(), /Terminez les sessions/);
  updates.installWhenIdle();
  assert.equal(installs, 0);
  busy = false;
  updates.installWhenIdle();
  updates.installWhenIdle();
  assert.equal(installs, 1);
  assert.deepEqual(states, ['checking', 'downloading', 'ready', 'installing']);
});

test('a failed check can be retried and an empty feed never starts a download', async () => {
  let checks = 0;
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() {
      if (++checks === 1) throw new Error('Offline');
      return { isUpdateAvailable: false };
    },
    downloadUpdate: () => assert.fail('Unexpected download')
  });
  const updates = createUpdates({ enabled: true, loadUpdater: () => updater, notify() {} });
  assert.equal(await updates.check(), 'error');
  assert.equal(await updates.check(), 'current');
});

test('private release checks wait for local authentication before loading the updater', async () => {
  let authenticated = false;
  let loads = 0;
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() { return { isUpdateAvailable: false }; }
  });
  const updates = createUpdates({
    enabled: true,
    hasAccess: () => authenticated,
    loadUpdater: () => { loads++; return updater; },
    notify() {}
  });
  assert.equal(await updates.check(), 'authentication-required');
  assert.equal(loads, 0);
  authenticated = true;
  assert.equal(await updates.check(), 'current');
  assert.equal(loads, 1);
  assert.equal(updater.logger, null);
});

test('the 0.x channel ignores the legacy 2.x release and downloads its next 0.x release', async () => {
  let version = '2.0.6';
  let downloads = 0;
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() { return { isUpdateAvailable: true, updateInfo: { version } }; },
    async downloadUpdate() { downloads++; }
  });
  const updates = createUpdates({ enabled: true, currentVersion: '0.9.1', loadUpdater: () => updater, notify() {} });
  assert.equal(await updates.check(), 'different-series');
  assert.equal(downloads, 0);
  version = '0.9.2';
  assert.equal(await updates.check(), 'ready');
  assert.equal(downloads, 1);
});
