'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const http = require('node:http');
const {
  isCDPReady, buildCometArguments, ensureCometRunning, listAvailableCourses,
  askCourseSelection, selectDefaultDifficulty
} = require('./startup');

test('existing CDP is reused without launching another browser', async () => {
  const report = {};
  await ensureCometRunning(report, {
    probe: async () => true,
    launch: async () => { throw new Error('Must not launch'); }
  });
  assert.equal(report.startup.started, false);
  assert.equal(report.startup.success, true);
});

test('closed browser is launched once, then CDP readiness is awaited', async () => {
  const report = {};
  let probes = 0;
  let launches = 0;
  await ensureCometRunning(report, {
    processState: async () => ({ running: false, ports: [] }),
    cdpUrl: 'http://127.0.0.1:9233', executable: 'C:\\Comet with spaces\\comet.exe',
    probe: async () => ++probes === 3,
    launch: async (executable, args) => {
      launches++;
      assert.equal(executable, 'C:\\Comet with spaces\\comet.exe');
      assert.ok(args.includes('--remote-debugging-port=9233'));
      assert.equal(args.at(-1), 'https://ynov.vimtails.fr/home/dashboard');
    },
    wait: async () => {}
  });
  assert.equal(launches, 1);
  assert.equal(report.startup.success, true);
});

test('an unreachable CDP times out without killing or repeatedly relaunching Comet', async () => {
  let now = 0;
  let launches = 0;
  await assert.rejects(ensureCometRunning({}, {
    processState: async () => ({ running: false, ports: [] }),
    executable: 'comet.exe', probe: async () => false,
    launch: async () => { launches++; }, now: () => now++, timeoutMs: 3, wait: async () => {}
  }), /ne répond pas/);
  assert.equal(launches, 1);
});

test('browser startup reports progress while waiting for the local connection', async () => {
  let elapsed = 0;
  const messages = [];
  await ensureCometRunning({}, {
    processState: async () => ({ running: false, ports: [] }),
    executable: 'comet.exe', probe: async () => elapsed >= 10000,
    launch: async () => {}, now: () => elapsed, timeoutMs: 12000,
    wait: async () => { elapsed += 5000; }, progress: message => messages.push(message)
  });
  assert.ok(messages.some(message => /5 s \/ 12 s/.test(message)));
  assert.match(messages.at(-1), /établie/);
});

test('automatic launch refuses a remote debug endpoint', () => {
  assert.throws(() => buildCometArguments('http://example.com:9222'), /local/);
  const args = buildCometArguments('http://localhost:9222', 'profile with spaces');
  assert.equal(args.filter(arg => arg.startsWith('--user-data-dir=')).length, 1);
});

test('cold start opens the requested learning site and keeps YQuest as the CLI default',async()=>{
  for(const startUrl of ['https://compte.groupe-voltaire.fr/','https://user.7speaking.com/home']){
    let probes=0;const launches=[];
    await ensureCometRunning({}, {startUrl,executable:'comet.exe',platform:'win32',progress:()=>{},processState:async()=>({running:false,ports:[]}),
      probe:async()=>++probes>1,launch:async(_exe,args)=>launches.push(args),wait:async()=>{}});
    assert.equal(launches.length,1);assert.equal(launches[0].at(-1),startUrl);
    assert.equal(launches[0].some(arg=>arg.includes('ynov.vimtails.fr')),false);
  }
  assert.equal(buildCometArguments('http://127.0.0.1:9222').at(-1),'https://ynov.vimtails.fr/home/dashboard');
  for(const bad of ['file:///etc/passwd','javascript:alert(1)','https://user:pass@example.test/'])assert.throws(()=>buildCometArguments('http://127.0.0.1:9222',undefined,bad));
});

test('a localhost HTTP service without a CDP websocket is not mistaken for Comet', async () => {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(await isCDPReady(`http://127.0.0.1:${server.address().port}`), false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

function menuIO(answers) {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', chunk => {
    text += chunk;
    if (chunk.toString().includes('Numéro, ou q')) {
      process.nextTick(() => {
        const answer = answers.shift();
        if (answer === undefined) input.end();
        else input.write(answer + '\n');
      });
    }
  });
  return { input, output, getText: () => text };
}

test('course menu accepts a valid number after rejecting invalid input', async () => {
  const courses = [{ title: 'Git', action: 'Participer' }, { title: 'Algorithmie', action: 'Continuer' }];
  const io = menuIO(['99', '2']);
  assert.equal(await askCourseSelection(courses, io), courses[1]);
  assert.match(io.getText(), /déjà inscrit/);
  assert.match(io.getText(), /numéro de 1 à 2/);
});

test('an enrolled course with Commencer is still identified as already joined', async () => {
  const courses = [{ title: 'Les bases de Go', action: 'Commencer', joined: true }];
  const io = menuIO(['1']);
  assert.equal(await askCourseSelection(courses, io), courses[0]);
  assert.match(io.getText(), /Les bases de Go \(déjà inscrit\)/);
});

test('q cancels the menu instead of picking a course', async () => {
  await assert.rejects(askCourseSelection([{ title: 'Go' }], menuIO(['q'])), { code: 'USER_CANCELLED' });
});

test('closed standard input cancels the menu cleanly', async () => {
  await assert.rejects(askCourseSelection([{ title: 'Go' }], menuIO([])), { code: 'USER_CANCELLED' });
});

test('locked, unavailable and external course links are excluded', async () => {
  const cards = [
    { title: 'Go', href: '/events/go', available: true },
    { title: 'Locked', href: '/events/locked', available: false },
    { title: 'External', href: 'https://example.com/events/elsewhere', available: true },
    { title: 'Other page', href: '/home/dashboard', available: true },
    { title: 'Malformed', href: 'https://[', available: true },
    { title: 'Credentials', href: 'https://a:b@ynov.vimtails.fr/events/other', available: true }
  ];
  const page = {
    locator: () => ({ first: () => ({ waitFor: async () => {} }), evaluateAll: async () => cards }),
    waitForFunction: async () => {}
  };
  assert.deepEqual((await listAvailableCourses(page)).map(course => course.title), ['Go']);
});

test('catalog reading distinguishes login redirects from missing cards', async () => {
  for (const login of ['initial', 'delayed', 'absent']) {
    let atLogin = login === 'initial';
    let waits = 0;
    const diagnostics = {};
    const page = {
      url: () => atLogin ? 'https://ynov.vimtails.fr/auth/login' : 'https://ynov.vimtails.fr/events',
      locator: () => ({ first: () => ({ waitFor: async () => {
        waits++;
        atLogin = login === 'delayed';
        throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' });
      } }) })
    };
    await assert.rejects(listAvailableCourses(page, { diagnostics, progress: () => {} }), {
      code: login === 'absent' ? 'YQUEST_CATALOG_UNAVAILABLE' : 'YQUEST_CATALOG_AUTH_REQUIRED'
    });
    assert.equal(diagnostics.state, login === 'absent' ? 'catalog-not-visible' : 'auth-required');
    assert.equal(waits, login === 'initial' ? 0 : 1);
  }
});

test('a pending catalog card times out without hiding accessible enrolled courses', async () => {
  const cards = [{ title: 'Go en cours', href: '/events/go', available: true },
    { title: 'Carte incomplète', href: '/events/pending', available: false }];
  const diagnostics = {};
  const messages = [];
  const page = {
    locator: () => ({ first: () => ({ waitFor: async () => {} }), evaluateAll: async () => cards }),
    waitForFunction: async (predicate, value, options) => {
      assert.equal(options.timeout, 75);
      throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' });
    }
  };
  const courses = await listAvailableCourses(page, { timeoutMs: 75, diagnostics, progress: text => messages.push(text) });
  assert.deepEqual(courses.map(course => course.title), ['Go en cours']);
  assert.equal(diagnostics.partial, true);
  assert.equal(diagnostics.totalCards, 2);
  assert.equal(diagnostics.availableCount, 1);
  assert.equal(diagnostics.excluded[0].title, 'Carte incomplète');
  assert.match(messages.join('\n'), /incomplètes[\s\S]*1 parcours/);
});

test('catalog reading does not hide browser disconnection errors', async () => {
  const page = {
    locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
    waitForFunction: async () => { throw new Error('Target page closed'); }
  };
  await assert.rejects(listAvailableCourses(page, { progress: () => {} }), /Target page closed/);
});

test('difficulty selects Facile before confirming and waits for dialog closure', async () => {
  const calls = [];
  const easy = { first() { return this; }, isVisible: async () => true, click: async () => { calls.push('easy'); } };
  const confirm = { first() { return this; }, isVisible: async () => true, click: async () => { calls.push('confirm'); } };
  const dialog = {
    isVisible: async () => true, innerText: async () => 'Choisir le niveau Facile',
    getByRole: (role, options) => options.name.test('Facile') ? easy : confirm,
    waitFor: async () => { calls.push('hidden'); }
  };
  const result = await selectDefaultDifficulty({ locator: () => ({ first: () => dialog }) });
  assert.equal(result.selected, 'Facile');
  assert.deepEqual(calls, ['easy', 'confirm', 'hidden']);
});

test('no difficulty dialog means no extra action', async () => {
  const result = await selectDefaultDifficulty({ locator: () => ({ first: () => ({ isVisible: async () => false }) }) });
  assert.equal(result.detected, false);
});

test('Windows leaves an open Comet alone when its local connection is unavailable', async () => {
  const report = {};
  await assert.rejects(ensureCometRunning(report, { platform: 'win32', probe: async () => false,
    processState: async () => ({ running: true, ports: [] }),
    launch: async () => assert.fail('Comet already has a window') }), error => error.code === 'COMET_RESTART_REQUIRED');
  assert.equal(report.startup.started, false);
});
