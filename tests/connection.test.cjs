'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeCDPUrl, cometExecutablePath } = require('../app/connection.cjs');
const { validateSettings, readSettings, DEFAULTS } = require('../app/settings.cjs');
const { ensureCometRunning, readCometProcessState, findCometExecutable } = require('../startup');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const pasted = String.raw`[[http://localhost:9222/\](http://localhost:9222/](http://localhost:9222/]\(http://localhost:9222/) "[http://localhost:9222/](http://localhost:9222/)")`;

test('plain, Markdown and nested pasted endpoints share one canonical address', () => {
  for (const input of [' http://localhost:9222/ ', '[Connexion](http://localhost:9222/)', '`http://localhost:9222/`', pasted]) {
    assert.equal(normalizeCDPUrl(input), 'http://localhost:9222');
    assert.equal(validateSettings({ ...DEFAULTS, cdpUrl: input }).cdpUrl, 'http://localhost:9222');
  }
  assert.equal(normalizeCDPUrl('[local](http://[::1]:9222/)'), 'http://[::1]:9222');
  assert.equal(normalizeCDPUrl('ws://localhost:9222/devtools/browser/id'), 'ws://localhost:9222/devtools/browser/id');
});

test('normalization rejects ambiguous, remote or malformed endpoint values', () => {
  for (const input of [
    '[http://localhost:9222](http://localhost:9333)',
    '[http://localhost:9222](http://evil.test:9222)',
    'http://localhost:9222/other', 'http://localhost:9222?x=1', 'http://localhost:9222/#hash',
    'http://u:p@localhost:9222', 'http://localhost:0', 'https://localhost:9222',
    'ws://remote.test:9222/devtools/browser/id', '', null, 'not a URL', 'http://localhost:9222\n'
  ]) assert.throws(() => normalizeCDPUrl(input), { code: 'INVALID_CDP_URL' });
});

test('loading pasted settings preserves unrelated choices and profile paths', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'comet-settings-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ ...DEFAULTS,
    cdpUrl: pasted, executable: '/Applications/Comet.app', userDataDir: '/Users/demo/Comet profile', maxUnits: 5 }));
  const settings = readSettings(directory);
  assert.equal(settings.cdpUrl, 'http://localhost:9222');
  assert.equal(settings.userDataDir, '/Users/demo/Comet profile');
  assert.equal(settings.maxUnits, 5);
});

test('an invalid CLI endpoint fails before probing or launching any process', async () => {
  const report = {};
  await assert.rejects(ensureCometRunning(report, { cdpUrl: 'not a URL',
    probe: async () => { throw new Error('Must not probe'); },
    launch: async () => { throw new Error('Must not launch'); } }), { code: 'INVALID_CDP_URL' });
  assert.equal(report.startup.started, false);
  assert.equal(report.startup.reason, 'invalid_endpoint');
});

test('a pasted CLI endpoint is normalized for both probing and launch arguments', async () => {
  let calls = 0;
  const seen = [];
  const report = {};
  await ensureCometRunning(report, { cdpUrl: pasted, executable: 'comet', platform: 'linux', progress: () => {},
    probe: async url => { seen.push(url); return ++calls > 1; },
    launch: async (file, args) => { assert.ok(args.includes('--remote-debugging-port=9222')); } });
  assert.deepEqual(seen, ['http://localhost:9222', 'http://localhost:9222']);
  assert.equal(report.startup.cdpUrl, 'http://localhost:9222');
});

test('the CLI engine passes the same normalized endpoint to probing and Playwright', async () => {
  const seen = [];
  const rootRequire = createRequire(require.resolve('../script.js'));
  const browser = { contexts: () => [{ pages: () => [{ isClosed: () => false,
    url: () => 'https://ynov.vimtails.fr/events/demo', title: async () => 'YQuest',
    locator: () => ({ waitFor: async () => {} }) }] }], close: async () => {} };
  const context = vm.createContext({ module: { exports: {} }, URL,
    __dirname: path.dirname(require.resolve('../script.js')), process: { env: { CDP_URL: pasted } },
    console: { error: () => {} }, setTimeout,
    require: name => name === 'playwright' ? { chromium: { connectOverCDP: async (url, options) => {
      seen.push(url);
      assert.equal(options.noDefaults, true);
      return browser;
    } } }
      : name === './startup' ? { ...rootRequire(name), ensureCometRunning: (report, options) =>
        ensureCometRunning(report, { ...options, progress: () => {}, probe: async url => { seen.push(url); return true; } }) }
        : rootRequire(name)
  });
  vm.runInContext(fs.readFileSync(require.resolve('../script.js'), 'utf8'), context);
  const report = { steps: {} };
  await context.module.exports.connectToTarget(report, { chooseCourse: false });
  assert.deepEqual(seen, ['http://localhost:9222', 'http://localhost:9222']);
});

test('CDP attachment supports a Comet that rejects browser context management', async () => {
  const rootRequire = createRequire(require.resolve('../script.js'));
  let calls = 0;
  const page = { isClosed: () => false, url: () => 'https://ynov.vimtails.fr/home/dashboard',
    title: async () => 'YQuest', locator: () => ({ waitFor: async () => {} }) };
  const browser = { contexts: () => [{ pages: () => [page] }], close: async () => {} };
  const context = vm.createContext({ module: { exports: {} }, URL,
    __dirname: path.dirname(require.resolve('../script.js')), process: { env: {}, platform: 'darwin' },
    console: { error: () => {} }, setTimeout,
    require: name => name === 'playwright' ? { chromium: { connectOverCDP: async (url, options) => {
      calls++;
      // Reproduire le refus d'initialisation signalé sur le Mac.
      if (!options.noDefaults) throw new Error('Protocol error (Browser.setDownloadBehavior): Browser context management is not supported.');
      assert.equal(options.timeout, 15000);
      return browser;
    } } } : name === './startup' ? { ...rootRequire(name), ensureCometRunning: async () => {} } : rootRequire(name)
  });
  vm.runInContext(fs.readFileSync(require.resolve('../script.js'), 'utf8'), context);
  const report = { steps: {} };
  const connected = await context.module.exports.connectToTarget(report, { chooseCourse: false });
  assert.equal(connected.pagePrincipale, page);
  assert.equal(report.steps.connection.success, true);
  assert.equal(report.steps.connection.noDefaults, true);
  assert.equal(calls, 1);
});

test('selecting a macOS app bundle resolves its actual binary', () => {
  const binary = '/Applications/Comet.app/Contents/MacOS/Comet';
  assert.equal(cometExecutablePath('/Applications/Comet.app/', 'darwin'), binary);
  assert.equal(findCometExecutable({ platform: 'darwin', env: { COMET_EXECUTABLE: '/Applications/Comet.app' }, exists: file => file === binary }), binary);
  assert.throws(() => findCometExecutable({ platform: 'darwin', env: { COMET_EXECUTABLE: '/missing/Comet.app' }, exists: () => false }), /chemin configuré/);
});

test('Windows and Mac prepare the Assistant before course selection without sending a request', async () => {
  const rootRequire = createRequire(require.resolve('../script.js'));
  for (const platform of ['win32', 'darwin']) {
    const events = [];
    const page = { isClosed: () => false, url: () => 'https://ynov.vimtails.fr/home/dashboard',
      title: async () => 'YQuest', locator: () => ({ waitFor: async () => {} }) };
    const browser = { contexts: () => [{ pages: () => [page] }], close: async () => { events.push('close'); } };
    const context = vm.createContext({ module: { exports: {} }, URL,
      __dirname: path.dirname(require.resolve('../script.js')), process: { env: {}, platform },
      console: { error: () => {} }, setTimeout,
      require: name => name === 'playwright' ? { chromium: { connectOverCDP: async () => browser } }
        : name === './assistant-panel' ? { ensureAssistantPanel: async (connected, target, report) => {
          assert.equal(connected, browser); assert.equal(target, page);
          events.push('assistant-open'); report.assistantPanel = { success: true };
        } }
          : name === './startup' ? { ...rootRequire(name), ensureCometRunning: async () => events.push('browser-ready'),
            selectCourseFromEvents: async () => events.push('choose-course') } : rootRequire(name)
    });
    vm.runInContext(fs.readFileSync(require.resolve('../script.js'), 'utf8'), context);
    const report = { steps: {} };
    await context.module.exports.connectToTarget(report, { prepareAssistant: true });
    assert.deepEqual(events, ['browser-ready', 'assistant-open', 'choose-course'], platform);
    assert.equal(report.assistantPanel.success, true);
  }
});

test('macOS process detection reads only the identified Comet processes', async () => {
  const calls = [];
  const state = await readCometProcessState({ platform: 'darwin', run: async (file, args) => {
    calls.push([file, args]);
    return file.endsWith('pgrep') ? { stdout: '123\n456\n' }
      : { stdout: '/Applications/Comet.app/Contents/MacOS/Comet --remote-debugging-port=9222\n' };
  } });
  assert.deepEqual(state, { running: true, ports: [9222] });
  assert.deepEqual(calls[1], ['/bin/ps', ['-p', '123,456', '-o', 'args=']]);
  assert.equal((await readCometProcessState({ platform: 'darwin', run: async () => { throw { code: 1 }; } })).running, false);
});

test('macOS already open without CDP requires Quit rather than another launch', async () => {
  const report = {};
  await assert.rejects(ensureCometRunning(report, { platform: 'darwin', probe: async () => false, progress: () => {},
    processState: async () => ({ running: true, ports: [] }),
    launch: async () => { throw new Error('Must not relaunch'); } }), error => {
    assert.equal(error.code, 'COMET_RESTART_REQUIRED');
    assert.match(error.message, /⌘Q/);
    return true;
  });
  assert.equal(report.startup.started, false);
  assert.equal(report.startup.reason, 'restart_required');
});

test('macOS pending CDP on the requested port is awaited without launching twice', async () => {
  let calls = 0;
  const report = {};
  await ensureCometRunning(report, { platform: 'darwin', progress: () => {},
    probe: async () => ++calls > 1,
    processState: async () => ({ running: true, ports: [9222] }),
    launch: async () => { throw new Error('Must not relaunch'); } });
  assert.equal(report.startup.success, true);
  assert.equal(report.startup.started, false);
});

test('macOS cold start accepts an app bundle and retains the chosen profile', async () => {
  let calls = 0;
  const report = {};
  await ensureCometRunning(report, { platform: 'darwin', executable: '/Applications/Comet.app',
    userDataDir: path.resolve('test-profile'), progress: () => {}, probe: async () => ++calls > 1,
    processState: async () => ({ running: false, ports: [] }),
    launch: async (file, args) => {
      assert.equal(file, '/Applications/Comet.app/Contents/MacOS/Comet');
      assert.ok(args.includes('--user-data-dir=' + path.resolve('test-profile')));
    } });
  assert.equal(report.startup.started, true);
  assert.equal(report.startup.success, true);
});

test('launch failures and early browser exits do not wait for the CDP timeout', async () => {
  for (const launch of [async () => { throw new Error('ENOENT'); }, async () => ({ exitCode: 7 })]) {
    const report = {};
    await assert.rejects(ensureCometRunning(report, { platform: 'linux', executable: 'comet',
      probe: async () => false, launch, progress: () => {}, wait: async () => { throw new Error('Must not wait'); } }),
    { code: 'COMET_LAUNCH_FAILED' });
    assert.equal(report.startup.success, false);
  }
});
