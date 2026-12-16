const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const source = fs.readFileSync(require.resolve('./script.js'), 'utf8');
function load(mockIntroduction = true, mockTransition = true, mockCourse = true, mockNavigation = true, mockProgress = true, startupOverrides = {}) {
  let tick = 0;
  const context = vm.createContext({
    require: name => name === './app/adapters/code-workspace.cjs' ? { ...require(name), describeWorkspace: async () => context.workspaceDescription || { label: 'Go', files: [] }, solveWorkspace: (...args) => context.workspaceSolver(...args) } : name === './assistant-panel' ? { ensureAssistantPanel: async (browser,page,report) => { report.assistantPanel = { success:true,url:'https://www.perplexity.ai/sidecar' }; } } : name === './startup' ? { ...require('./startup'), ensureCometRunning: async () => {}, ...startupOverrides } : name === 'node:fs' ? { writeFileSync: (filename,data) => context.savedFiles?.push({filename,data}), mkdirSync: () => {} } : name === 'node:perf_hooks'
      ? { performance: { now: () => (tick += 1000) } } : require(name),
    module: {}, __dirname, URL, process: { env: {} }, reports: [],
    console: { log: text => context.reports.push(JSON.parse(text)), error: () => {} },
    setTimeout: callback => { callback(); }
  });
  vm.runInContext(source, context);
  if (mockProgress) vm.runInContext('dismissProgressNotification = async () => ({ detected: false, clicked: false });', context);
  if (mockIntroduction) vm.runInContext('dismissChapterIntroduction = async () => ({ detected: false, skipped: false });', context);
  vm.runInContext('isChapterComplete = async () => false; isLesson = async () => false; isQuiz = async () => false; isGitExercise = async () => false; activityNeedsManualAction = async () => false;', context);
  if (mockNavigation) vm.runInContext('clickCourseNavigation = async (page, button) => button.click();', context);
  if (mockCourse) vm.runInContext('continueCourse = async () => ({ clicked: false });', context);
  if (mockTransition) vm.runInContext('waitForNextState = async () => {};', context);
  return context;
}
test('tutorial branch skips assistant discovery and closes CDP', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.closed = false;
    connectToTarget = async (_, options) => {
      if (!options.prepareAssistant) throw new Error('Le panneau doit être préparé au démarrage');
      return { browser: { close: async () => { closed = true; } }, pagePrincipale: {} };
    };
    globalThis.tutorialCalls = 0;
    continueToNextExercise = async () => ({ detected: ++tutorialCalls === 1, clicked: tutorialCalls === 1 });
    globalThis.advanced = false;
    isChapterComplete = async () => advanced;
    continueToNextChapter = async () => { if (advanced) return { detected: false, clicked: false }; advanced = true; return { detected: true, clicked: true }; };
    discoverAssistant = async () => { throw new Error('Assistant must not be used'); };
    main();
  `, c);
  assert.equal(c.closed, true);
  assert.equal(c.process.exitCode, 0);
});
test('insertion preserves Unicode, tabs and newlines exactly', async () => {
  const c = load();
  let value = '';
  c.editor = { waitFor: async () => {}, focus: async () => {}, fill: async x => { value = x; }, inputValue: async () => value };
  c.page = { locator: () => ({ first: () => c.editor }) };
  c.solution = 'package main\n// été 😀\n\tfunc main() {}';
  const report = await vm.runInContext('insertAndMeasure(page, solution)', c);
  assert.equal(value, c.solution);
  assert.equal(report.contentMatches, true);
  assert.equal(report.charactersInserted, c.solution.length);
});
test('insertion aborts when editor changes supplied text', async () => {
  const c = load();
  c.page = { locator: () => ({ first: () => ({ waitFor: async () => {}, focus: async () => {}, fill: async () => {}, inputValue: async () => 'incorrect' }) }) };
  await assert.rejects(vm.runInContext("insertAndMeasure(page, 'abc')", c), /Divergence/);
});

test('incremental correction preserves surrounding code and Unicode with variable delays', async () => {
  const c = load();
  c.before = '// 😀\npackage main\n// before\nf(nouveauCout)\n// after';
  c.after = c.before.replace('f(nouveauCout)', 'f(float64(nouveauCout))');
  let value = c.before;
  const values = [];
  const editor = { waitFor: async () => {}, focus: async () => {}, inputValue: async () => value,
    fill: async next => { values.push(next); value = next; } };
  c.page = { locator: () => ({ first: () => editor }) };
  const result = await vm.runInContext('insertAndMeasure(page, after, { previousSource: before })', c);
  assert.equal(value, c.after);
  assert.ok(result.charactersInserted < 30);
  assert.ok(result.accumulatedDelayMs > 0);
  assert.ok(values.every(text => text.startsWith('// 😀\npackage main\n// before\nf(') && text.endsWith(')\n// after')));
  assert.equal(result.contentMatches, true);
});

test('incremental correction supports deletion and refuses edits made since analysis', async () => {
  const c = load();
  let value = 'abcXdef';
  const editor = { waitFor: async () => {}, focus: async () => {}, inputValue: async () => value,
    fill: async next => { value = next; } };
  c.page = { locator: () => ({ first: () => editor }) };
  assert.equal((await vm.runInContext("insertAndMeasure(page, 'abcdef', { previousSource: 'abcXdef' })", c)).contentMatches, true);
  assert.equal(value, 'abcdef');
  await assert.rejects(vm.runInContext("insertAndMeasure(page, 'something', { previousSource: 'outdated' })", c), /code a changé/);
  assert.equal(value, 'abcdef');
});
test('unrelated page inputs are ignored during assistant discovery', async () => {
  const c = load();
  c.browser = { contexts: () => [{ pages: () => [{ isClosed: () => false, url: () => 'https://example.com', frames: () => [], locator: () => { throw new Error('Unrelated page inspected'); } }] }] };
  assert.equal(await vm.runInContext('findAssistantSurface(browser, {})', c), null);
});
test('missing YQuest gives an explicit error and closes connection', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.closed = false;
    chromium.connectOverCDP = async () => ({ contexts: () => [], close: async () => { closed = true; } });
  `, c);
  await assert.rejects(vm.runInContext('connectToTarget({ steps: {} }, { chooseCourse: false })', c), /YQuest introuvable/);
  assert.equal(c.closed, true);
});

test('YQuest discovery skips a page closing during isVisible and rescans restored tabs', async () => {
  const c = load();
  let scans = 0;
  let closed = false;
  const stale = {
    isClosed: () => closed, url: () => 'https://ynov.vimtails.fr/home/dashboard', title: async () => '',
    getByRole: () => ({ isVisible: async () => { closed = true; throw new Error('locator.isVisible: Target page, context or browser has been closed'); } })
  };
  const restored = { isClosed: () => false, url: () => stale.url(), title: async () => 'YQuest' };
  c.browser = { isConnected: () => true, contexts: () => [{ pages: () => ++scans === 1 ? [stale] : [restored] }] };
  c.diagnostics = {};
  const found = await vm.runInContext('findYQuestPage(browser,{diagnostics})', c);
  assert.equal(found, restored);
  assert.equal(scans, 2);
  assert.equal(c.diagnostics.closedPagesSkipped, 1);
  assert.match(c.diagnostics.lastTransientError, /Target page/);
});

test('YQuest discovery waits for tabs initially absent and preserves unrelated errors', async () => {
  const c = load();
  let scans = 0;
  const restored = { isClosed: () => false, url: () => 'https://ynov.vimtails.fr/home/dashboard', title: async () => 'YQuest' };
  c.browser = { contexts: () => [{ pages: () => ++scans > 2 ? [restored] : [] }] };
  assert.equal(await vm.runInContext('findYQuestPage(browser)', c), restored);
  assert.equal(scans, 3);
  c.browser = { contexts: () => [{ pages: () => [{ ...restored, title: async () => { throw new Error('Unexpected API error'); } }] }] };
  await assert.rejects(vm.runInContext('findYQuestPage(browser)', c), /Unexpected API error/);
});

test('startup reconnects a lost browser before returning a restored YQuest page', async () => {
  const c = load();
  vm.runInContext(`
    globalThis.connections = 0; globalThis.closed = 0;
    globalThis.restored = { isClosed: () => false, url: () => 'https://ynov.vimtails.fr/home/dashboard',
      title: async () => 'YQuest', locator: () => ({waitFor:async()=>{}}) };
    chromium.connectOverCDP = async () => {
      const number = ++connections;
      return { isConnected: () => number > 1, contexts: () => [{pages:()=>[restored]}], close:async()=>{closed++;} };
    };
    globalThis.connectionReport = { steps: {} };
  `, c);
  const connected = await vm.runInContext('connectToTarget(connectionReport,{chooseCourse:false})', c);
  assert.equal(connected.pagePrincipale, c.restored);
  assert.equal(c.connections, 2);
  assert.equal(c.closed, 1);
  assert.equal(c.connectionReport.steps.connection.success, true);
  assert.deepEqual(Array.from(c.connectionReport.steps.connection.attempts, row => row.success), [false, true]);
});

test('startup retries remain bounded and cancellation never reconnects', async () => {
  for (const cancelled of [false, true]) {
    const c = load();
    c.cancelled = cancelled;
    vm.runInContext(`
      globalThis.connections = 0; globalThis.closed = 0;
      chromium.connectOverCDP = async () => {
        connections++;
        return { isConnected:()=>false, close:async()=>{closed++;} };
      };
      globalThis.connectionReport = {steps:{}};
    `, c);
    await assert.rejects(vm.runInContext(`connectToTarget(connectionReport,{chooseCourse:false,
      onBrowser: () => { if(cancelled) activeSignal = {aborted:true}; }
    })`, c), { code: cancelled ? 'USER_CANCELLED' : 'COMET_CONNECTION_LOST' });
    assert.equal(c.connections, cancelled ? 1 : 3);
    assert.equal(c.closed, c.connections);
  }
});

test('a closed page after course selection starts does not replay the selection', async () => {
  let selections = 0;
  const c = load(true, true, true, true, true, { selectCourseFromEvents: async () => {
    selections++;
    throw new Error('Target page, context or browser has been closed');
  } });
  vm.runInContext(`
    globalThis.connections = 0;
    const page = {isClosed:()=>false,url:()=>'https://ynov.vimtails.fr/home/dashboard',title:async()=>'YQuest',
      locator:()=>({waitFor:async()=>{}})};
    chromium.connectOverCDP = async () => {connections++;return {contexts:()=>[{pages:()=>[page]}],close:async()=>{}};};
  `, c);
  await assert.rejects(vm.runInContext('connectToTarget({steps:{}})', c), /has been closed/);
  assert.equal(c.connections, 1);
  assert.equal(selections, 1);
});
test('assistant extracts a new Go block instead of an old answer', async () => {
  const c = load();
  const old = 'package main\nfunc old() {}';
  const fresh = 'package main\nfunc first() {}\nfunc main() {}';
  let sent = false;
  const input = { waitFor: async () => {}, focus: async () => {}, fill: async () => {}, press: async () => { sent = true; } };
  c.page = {
    locator: selector => selector === 'body'
      ? { innerText: async () => sent ? 'old body new answer' : 'old body' }
      : selector === 'pre code, pre'
        ? { allTextContents: async () => sent ? [old, fresh] : [old] }
        : { first: () => input },
    getByRole: () => ({ isVisible: async () => false })
  };
  assert.equal(await vm.runInContext("requestAssistantSolution(page, 'exercise')", c), fresh);
});
test('normal workflow is sequential and refuses verification after mismatch', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.calls = [];
    continueToNextChapter = async () => ({ detected: false, clicked: false });
    connectToTarget = async () => ({ browser: { close: async () => { calls.push('close'); } }, pagePrincipale: {} });
    continueToNextExercise = async () => { calls.push('tutorial'); return { detected: false }; };
    discoverAssistant = async () => { calls.push('assistant'); return {}; };
    extractInstructions = async () => { calls.push('instructions'); return 'exercise'; };
    requestAssistantSolution = async () => { calls.push('solution'); return 'code'; };
    resetEditor = async () => { calls.push('reset'); return {}; };
    insertAndMeasure = async () => { calls.push('insert'); return { contentMatches: false }; };
    validateInterface = async () => { calls.push('verify'); };
    main();
  `, c);
  assert.deepEqual(Array.from(c.calls), ['tutorial', 'assistant', 'instructions', 'solution', 'reset', 'insert', 'close']);
  assert.equal(c.process.exitCode, 1);
});
test('an unsupported interaction stops before assistant discovery or code replacement', async () => {
  const c=load();
  await vm.runInContext(`
    connectToTarget=async()=>({browser:{close:async()=>{}},pagePrincipale:{url:()=> 'https://ynov.vimtails.fr/events/html/mini-games/6'}});
    continueToNextExercise=async()=>({clicked:false});
    continueToNextChapter=async()=>({detected:false,clicked:false});
    activityNeedsManualAction=async()=>true;
    readPageState=async()=>({url:'https://ynov.vimtails.fr/events/html/mini-games/6'});
    discoverAssistant=async()=>{throw new Error('Assistant must not be requested');};
    main();
  `,c);
  assert.equal(c.process.exitCode,1);
  assert.equal(c.reports[0].errorCode,'YQUEST_INTERACTION_UNSUPPORTED');
  assert.match(c.reports[0].error,/intervention manuelle/);
});
test('plain-text response survives conversation rerender and keeps every function', async () => {
  const c = load();
  let prompt;
  let sent = false;
  const fresh = 'package main\nfunc helper() {}\nfunc main() {}';
  const input = { waitFor: async () => {}, focus: async () => {}, fill: async x => { prompt = x; }, press: async () => { sent = true; } };
  c.page = {
    locator: selector => selector === 'body'
      ? { innerText: async () => sent ? 'rerendered history\n' + prompt + '\nRecherche terminée\n' + fresh + '\n1 source' : 'previous history' }
      : selector === 'pre code, pre'
        ? { allTextContents: async () => [] }
        : { first: () => input },
    getByRole: () => ({ isVisible: async () => false })
  };
  assert.equal(await vm.runInContext("requestAssistantSolution(page, 'exercise with starter code')", c), fresh);
});
test('Go parser refuses the screenshot syntax before insertion', () => {
  const c = load();
  c.solution = 'package main\nfunc Total(coffres []int) int {\ntotal := 0\nfor _, pieces := range coffres {\ntotal += pieces\n} return total\n}';
  assert.throws(() => vm.runInContext('prepareGoSolution(solution)', c), /Solution Go invalide/);
});
test('Go parser accepts and formats the corrected Total function', () => {
  const c = load();
  c.solution = 'package main\nfunc Total(coffres []int) int {\ntotal := 0\nfor _, pieces := range coffres {\ntotal += pieces\n}\nreturn total\n}';
  const result = vm.runInContext('prepareGoSolution(solution)', c);
  assert.match(result, /\n\t}\n\treturn total\n/);
});
function validationPage(after) {
  let clicked = false;
  const button = {
    innerText: async () => 'VÉRIFIER',
    waitFor: async () => {}, evaluate: async () => true,
    boundingBox: async () => ({ x: 0, y: 0, width: 100, height: 40 }),
    click: async () => { clicked = true; }
  };
  return {
    locator: selector => selector === 'body'
      ? { innerText: async () => clicked ? after : '2 / 10 FONCTIONS' }
      : { first: () => button, allTextContents: async () => [] },
    mouse: { move: async () => {}, click: async () => { clicked = true; } }, waitForFunction: async () => {}
  };
}
test('YQuest compiler rejection is reported as failure after clicking', async () => {
  const c = load();
  c.page = validationPage('Le compilateur Go refuse ton code.\nLigne 7 : return inattendu');
  await assert.rejects(vm.runInContext('validateInterface(page)', c), /YQuest a refusé/);
});

test('YQuest failure includes the compiler diagnostic instead of only the failed-check count', async () => {
  const c = load();
  c.page = validationPage('1 vérification(s) en échec sur 1.\n0/100\nTon code s’exécute sans erreur\nmain.go:95:40: cannot use nouveauCout (variable of type int) as float64 value in argument to viz.EnqueueCost');
  await assert.rejects(vm.runInContext('validateInterface(page)', c), error => {
    assert.equal(error.code, 'YQUEST_VALIDATION_FAILED');
    assert.match(error.details, /main.go:95:40: cannot use nouveauCout.*float64.*viz.EnqueueCost/);
    return true;
  });
});

test('rejected code is backed up, corrected and verified sequentially', async () => {
  const c = load();
  c.savedFiles = [];
  await vm.runInContext(`
    globalThis.actions = [];
    globalThis.checks = 0;
    globalThis.report = { steps: {} };
    globalThis.original = 'package main\\nfunc main() {}\\n';
    globalThis.corrected = 'package main\\nfunc main() { println(1) }\\n';
    globalThis.page = { locator: () => ({ first: () => ({ inputValue: async () => original }) }) };
    validateInterface = async () => {
      actions.push('validate');
      if (++checks === 1) throw Object.assign(new Error('refused'), { code: 'YQUEST_VALIDATION_FAILED', details: 'main.go:95:40: cannot use nouveauCout as float64' });
      return { accepted: true };
    };
    requestAssistantSolution = async (assistant, prompt) => {
      actions.push('assistant');
      if (!prompt.includes('main.go:95:40') || !prompt.includes(original)) throw new Error('Missing repair context');
      return corrected;
    };
    insertAndMeasure = async (page, solution, options) => {
      actions.push('insert');
      if (options.previousSource !== original) throw new Error('Full retyping instead of correction');
      return { contentMatches: true };
    };
  `, c);
  const result = await vm.runInContext("validateWithCorrections(page, {}, 'Consignes', original, report)", c);
  assert.deepEqual(Array.from(c.actions), ['validate', 'assistant', 'insert', 'validate']);
  assert.equal(result.accepted, true);
  assert.equal(c.savedFiles.length, 1);
  assert.equal(JSON.parse(c.savedFiles[0].data).source, c.original);
  assert.equal(c.report.steps.corrections[0].accepted, true);
});

test('correction stops after two attempts and does not retry unrelated failures', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.requests = 0;
    globalThis.checks = 0;
    globalThis.current = 'package main\\nfunc main() {}\\n';
    globalThis.page = { locator: () => ({ first: () => ({ inputValue: async () => current }) }) };
    globalThis.report = { steps: {} };
    validateInterface = async () => {
      checks++;
      throw Object.assign(new Error('Still refused'), { code: 'YQUEST_VALIDATION_FAILED', details: 'main.go:1:1: failure' });
    };
    requestAssistantSolution = async () => { requests++; return 'package main\\nfunc main() { println(' + requests + ') }\\n'; };
    insertAndMeasure = async (page, solution) => { current = solution; return { contentMatches: true }; };
  `, c);
  await assert.rejects(vm.runInContext("validateWithCorrections(page, {}, 'exercise', current, report)", c), /Still refused/);
  assert.equal(c.requests, 2);
  assert.equal(c.checks, 3);
  assert.equal(c.report.steps.corrections.length, 2);
  vm.runInContext("validateInterface = async () => { throw new Error('Connection lost'); };", c);
  await assert.rejects(vm.runInContext("validateWithCorrections(page, {}, 'exercise', current, report)", c), /Connection lost/);
  assert.equal(c.requests, 2);
});

test('an unchanged assistant correction stops before insertion or a second submission', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.current = 'package main\\n\\nfunc main() {}\\n';
    globalThis.page = { locator: () => ({ first: () => ({ inputValue: async () => current }) }) };
    globalThis.checks = 0;
    validateInterface = async () => { checks++; throw Object.assign(new Error('refused'), { code: 'YQUEST_VALIDATION_FAILED', details: 'main.go:1:1: failure' }); };
    requestAssistantSolution = async () => current;
    insertAndMeasure = async () => { throw new Error('Must not insert'); };
  `, c);
  await assert.rejects(vm.runInContext("validateWithCorrections(page, {}, 'exercise', current, { steps: {} })", c), /identique au code refusé/);
  assert.equal(c.checks, 1);
});
test('YQuest advancement confirms acceptance', async () => {
  const c = load();
  c.page = validationPage('3 / 10 FONCTIONS');
  const result = await vm.runInContext('validateInterface(page)', c);
  assert.equal(result.accepted, true);
  assert.equal(result.clicked, true);
});
for (const [label, visible, enabled] of [
  ['available', true, true], ['absent', false, true], ['disabled', true, false]
]) {
  test(`next chapter button: ${label}`, async () => {
    const c = load();
    let clicks = 0;
    const button = {
      isVisible: async () => visible, isEnabled: async () => enabled,
      click: async () => { clicks++; }
    };
    c.page = {
      getByRole: (role, options) => {
        assert.equal(role, 'button');
        assert.equal(options.name.test('Chapitre suivant'), true);
        return { filter: () => ({ first: () => button }) };
      }, bringToFront: async () => {}
    };
    const result = await vm.runInContext('continueToNextChapter(page)', c);
    assert.equal(result.clicked, visible && enabled);
    assert.equal(clicks, visible && enabled ? 1 : 0);
  });
}
test('existing chapter completion skips assistant and closes normally', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.closed = false;
    connectToTarget = async () => ({ browser: { close: async () => { closed = true; } }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected: false, clicked: false });
    globalThis.advanced = false;
    isChapterComplete = async () => advanced;
    continueToNextChapter = async () => { if (advanced) return { detected: false, clicked: false }; advanced = true; return { detected: true, clicked: true }; };
    discoverAssistant = async () => { throw new Error('Assistant must not be used'); };
    main();
  `, c);
  assert.equal(c.closed, true);
  assert.equal(c.process.exitCode, 0);
});
test('chapter introduction is skipped and disappearance awaited', async () => {
  const c = load(false);
  const calls = [];
  const novel = {
    isVisible: async () => true,
    getByRole: (role, options) => {
      assert.equal(options.name.test('Passer'), true);
      return { click: async () => { calls.push('skip'); } };
    },
    waitFor: async options => { assert.equal(options.state, 'hidden'); calls.push('hidden'); }
  };
  c.page = { locator: selector => { assert.match(selector, /th-novel.*lg-novel/); return { first: () => novel }; }, bringToFront: async () => {} };
  const result = await vm.runInContext('dismissChapterIntroduction(page)', c);
  assert.deepEqual(calls, ['skip', 'hidden']);
  assert.equal(result.skipped, true);
});
test('absent introduction does not click anything', async () => {
  const c = load(false);
  c.page = { locator: () => ({ first: () => ({ isVisible: async () => false }) }) };
  const result = await vm.runInContext('dismissChapterIntroduction(page)', c);
  assert.equal(result.detected, false);
});
test('blocked introduction prevents assistant request', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.assistantUsed = false;
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    dismissChapterIntroduction = async () => { throw new Error('Introduction toujours visible'); };
    discoverAssistant = async () => { assistantUsed = true; };
    main();
  `, c);
  assert.equal(c.assistantUsed, false);
  assert.equal(c.process.exitCode, 1);
});
test('chapter loop solves three exercises in sequence and stops after advancing once', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.completed = 0;
    globalThis.advances = 0;
    globalThis.calls = [];
    globalThis.closed = false;
    connectToTarget = async () => ({ browser: { close: async () => { closed = true; } }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected: false, clicked: false });
    continueToNextChapter = async () => {
      if (completed < 3) return { detected: false, clicked: false };
      if (advances) return { detected: false, clicked: false };
      advances++;
      return { detected: true, clicked: true };
    };
    isChapterComplete = async () => advances > 0;
    discoverAssistant = async () => { calls.push('assistant'); return {}; };
    extractInstructions = async () => 'exercise ' + completed;
    requestAssistantSolution = async () => { calls.push('request'); return 'package main\\nfunc main() {}'; };
    resetEditor = async () => { calls.push('reset'); return {}; };
    insertAndMeasure = async () => { calls.push('insert'); return { contentMatches: true }; };
    validateInterface = async () => { calls.push('verify'); completed++; return { accepted: true }; };
    main();
  `, c);
  assert.equal(c.completed, 3);
  assert.equal(c.advances, 1);
  assert.equal(c.closed, true);
  assert.deepEqual(Array.from(c.calls), Array(3).fill(['assistant', 'request', 'reset', 'insert', 'verify']).flat());
  assert.equal(c.reports[0].chapterCompleted, true);
  assert.equal(c.reports[0].exercisesCompleted, 3);
  assert.equal(c.reports[0].iterations.length, 5);
  assert.equal(c.process.exitCode, 0);
});
test('stuck tutorial terminates with an error instead of looping forever', async () => {
  const c = load();
  await vm.runInContext(`
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected: true, clicked: true });
    discoverAssistant = async () => { throw new Error('Must not request a solution'); };
    main();
  `, c);
  assert.equal(c.process.exitCode, 1);
  assert.match(c.reports[0].error, /Tutoriel bloqué/);
  assert.equal(c.reports[0].chapterCompleted, false);
});
test('final chapter completion without a next button stops normally', async () => {
  const c = load();
  await vm.runInContext(`
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected: false, clicked: false });
    isChapterComplete = async () => true;
    continueToNextChapter = async () => ({ detected: false, clicked: false });
    discoverAssistant = async () => { throw new Error('Must not request a solution'); };
    main();
  `, c);
  assert.equal(c.process.exitCode, 0);
  assert.equal(c.reports[0].chapterCompleted, true);
});
for (const [name, readOnly, modalVisible, expected] of [
  ['animation still running', true, false, false],
  ['completion dialog appears', true, true, true],
  ['next editor is ready', false, false, true]
]) {
  test(`transition readiness: ${name}`, async () => {
    const c = load(true, false);
    const element = { getClientRects: () => [1] };
    c.document = {
      body: { innerText: '' },
      querySelector: selector => selector === 'th-completion-modal' ? (modalVisible ? element : null)
        : selector === 'textarea.input-textarea' ? { ...element, readOnly, disabled: false } : null,
      querySelectorAll: selector => selector.startsWith('th-completion-modal > *, th-novel > *') ? (modalVisible ? [element] : [])
        : selector === 'button' ? [{ ...element, innerText: 'Vérifier', disabled: false }] : []
    };
    let result;
    c.page = { waitForFunction: async predicate => { result = Boolean(predicate()); } };
    await vm.runInContext('waitForNextState(page)', c);
    assert.equal(result, expected);
  });
}
for (const [state, expected] of [
  ['completion', 'return_to_course'], ['overview', 'resume_course'],
  ['start', 'start_exercise'], ['welcome', 'welcome_next']
]) {
  test(`course navigation handles ${state}`, async () => {
    const c = load(true, true, false);
    const calls = [];
    const makeButton = label => ({
      isVisible: async () => (state === 'completion' && label === 'RETOUR AU PARCOURS') ||
        (state === 'overview' && label === 'CONTINUER') ||
        (state === 'start' && label === "COMMENCER L'EXERCICE"),
      isEnabled: async () => true,
      click: async () => { calls.push(label); }, waitFor: async () => {}
    });
    const locate = (role, options) => {
      const labels = ['RETOUR AU PARCOURS', 'CONTINUER', "COMMENCER L'EXERCICE"];
      const label = labels.find(label => options.name.test(label));
      const button = makeButton(label);
      return { filter: () => ({ first: () => button }), ...button };
    };
    c.page = {
      locator: selector => selector === 'body' ? { innerText: async () => '' } : { first: () => ({
        isVisible: async () => state === 'welcome' && selector === '[role="dialog"].vn:visible',
        getByRole: (role, options) => {
          assert.equal(options.name.test("Commencer l'exercice"), true);
          return { first: () => ({ click: async () => { calls.push('welcome'); } }) };
        }
      }) },
      getByText: () => ({ waitFor: async () => {} }),
      getByRole: locate
    };
    c.complete = state === 'completion';
    vm.runInContext('isChapterComplete = async () => complete;', c);
    const result = await vm.runInContext('continueCourse(page)', c);
    assert.equal(result.action, expected);
    assert.equal(calls.length, 1);
  });
}
test('course loop returns to overview, resumes and starts before requesting a solution', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.actions = [];
    globalThis.route = 0;
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected: false, clicked: false });
    continueCourse = async () => {
      const action = ['return_to_course', 'resume_course', 'start_exercise'][route++];
      if (action) { actions.push(action); return { clicked: true, action }; }
      return { clicked: false };
    };
    continueToNextChapter = async () => ({ detected: false, clicked: false });
    discoverAssistant = async () => { actions.push('assistant'); return {}; };
    extractInstructions = async () => 'exercise';
    requestAssistantSolution = async () => { actions.push('solution'); return 'package main\\nfunc main() {}'; };
    resetEditor = async () => ({});
    insertAndMeasure = async () => ({ contentMatches: true });
    validateInterface = async () => { actions.push('submit'); throw new Error('End of simulation'); };
    main();
  `, c);
  assert.deepEqual(Array.from(c.actions), ['return_to_course', 'resume_course', 'start_exercise', 'assistant', 'solution', 'submit']);
});

test('progress notifications are dismissed before tutorials, navigation or assistant requests', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.actions = [];
    globalThis.notifications = 0;
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    dismissProgressNotification = async () => {
      const action = ['dismiss_level_up', 'dismiss_module_completion'][notifications++];
      if (action) { actions.push(action); return { detected: true, clicked: true, action }; }
      return { detected: false, clicked: false };
    };
    continueToNextExercise = async () => { actions.push('tutorial'); return { detected: false, clicked: false }; };
    continueCourse = async () => { actions.push('navigation'); return { clicked: false, courseCompleted: true }; };
    discoverAssistant = async () => { throw new Error('Assistant must not be called'); };
    main();
  `, c);
  assert.deepEqual(Array.from(c.actions), ['dismiss_level_up', 'dismiss_module_completion', 'tutorial', 'navigation']);
  assert.equal(c.reports[0].iterations[0].steps.progressNotification.action, 'dismiss_level_up');
  assert.equal(c.reports[0].iterations[1].steps.progressNotification.action, 'dismiss_module_completion');
  assert.equal(c.reports[0].courseCompleted, true);
  assert.equal(c.process.exitCode, 0);
});
test('question answers accept one radio choice and exact select/text values', () => {
  const c = load();
  c.controls = [
    { index: 0, type: 'radio', name: 'q1' }, { index: 1, type: 'radio', name: 'q1' },
    { index: 2, type: 'select', options: [{ value: 'linear', disabled: false }] },
    { index: 3, type: 'number' }
  ];
  c.response = '```json\n{"answers":[{"index":1,"value":true},{"index":2,"value":"linear"},{"index":3,"value":"42"}]}\n```';
  assert.equal(vm.runInContext('parseQuestionAnswers(response, controls).length', c), 3);
});
for (const [label, answers] of [
  ['unknown control', [{ index: 99, value: true }]],
  ['duplicate control', [{ index: 0, value: true }, { index: 0, value: true }]],
  ['two radio choices', [{ index: 0, value: true }, { index: 1, value: true }]],
  ['invalid radio value', [{ index: 0, value: 'click()' }]]
]) {
  test(`question answers reject ${label}`, () => {
    const c = load();
    c.controls = [{ index: 0, type: 'radio', name: 'q1' }, { index: 1, type: 'radio', name: 'q1' }];
    c.response = JSON.stringify({ answers });
    assert.throws(() => vm.runInContext('parseQuestionAnswers(response, controls)', c));
  });
}
test('lesson blocks are processed sequentially before course navigation', async () => {
  const c = load();
  await vm.runInContext(`
    globalThis.completed = 0;
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected: false, clicked: false });
    continueToNextChapter = async () => ({ detected: false, clicked: false });
    continueCourse = async () => completed === 2 ? { clicked: false, courseCompleted: true } : { clicked: false };
    discoverAssistant = async () => ({});
    isLesson = async () => true;
    solveLessonBlock = async () => { completed++; return { success: true }; };
    main();
  `, c);
  assert.equal(c.completed, 2);
  assert.equal(c.reports[0].questionBlocksCompleted, 2);
  assert.equal(c.reports[0].courseCompleted, true);
  assert.equal(c.process.exitCode, 0);
});

test('invalid QCM plans are corrected sequentially with exact feedback before any answer is applied', async () => {
  const c = load();
  c.diagnostics = {};
  c.controls = [{ index: 0, type: 'radio', name: 'q1' }];
  c.prompts = [];
  vm.runInContext(`requestAssistantSolution = async (assistant, prompt, format) => {
    prompts.push({prompt, format});
    return prompts.length === 1 ? '{"answers":[{"index":0,"value":"true"}]}'
      : prompts.length === 2 ? 'JSON tronqué' : '{"answers":[{"index":0,"value":true}]}';
  };`, c);
  const answers = await vm.runInContext('requestQuestionAnswers({}, "Cours et question complets", controls, diagnostics)', c);
  assert.equal(answers[0].value, true);
  assert.equal(c.prompts.length, 3);
  assert.match(c.prompts[1].prompt, /Cours et question complets[\s\S]*Choix QCM invalide/);
  assert.match(c.prompts[1].prompt, /"value":"true"/);
  assert.match(c.prompts[2].prompt, /JSON tronqué/);
  assert.ok(c.prompts.every(prompt => prompt.format === 'json'));
  assert.deepEqual(Array.from(c.diagnostics.attempts, attempt => attempt.success), [false, false, true]);
  assert.equal(c.diagnostics.success, true);
});

test('persistent invalid QCM plans stop after three attempts and preserve diagnostics', async () => {
  const c = load();
  c.diagnostics = {};
  c.controls = [{ index: 0, type: 'radio', name: 'q1' }];
  vm.runInContext('requestAssistantSolution = async () => \'{"answers":[{"index":0,"value":false}]}\';', c);
  await assert.rejects(vm.runInContext('requestQuestionAnswers({}, "question", controls, diagnostics)', c),
    { code: 'QCM_INVALID_ANSWERS', message: /après 3 tentatives.*Choix QCM invalide/ });
  assert.equal(c.diagnostics.attempts.length, 3);
  assert.equal(c.diagnostics.success, false);
});

test('QCM retry does not swallow assistant connection errors or cancellation', async () => {
  for (const cancelled of [false, true]) {
    const c = load();
    c.cancelled = cancelled;
    c.diagnostics = {};
    vm.runInContext(`globalThis.calls = 0;
      requestAssistantSolution = async () => {
        calls++;
        if (!cancelled) throw new Error('Connexion interrompue');
        activeSignal = { aborted: true };
        return '{}';
      };`, c);
    await assert.rejects(vm.runInContext('requestQuestionAnswers({}, "question", [], diagnostics)', c),
      cancelled ? { code: 'USER_CANCELLED' } : /Connexion interrompue/);
    assert.equal(c.calls, 1);
    assert.equal(c.diagnostics.attempts.length, 0);
  }
});
test('quiz retries an invalid plan before applying checked states and submits once', async () => {
  const c = load();
  let current = 0;
  let submitted = 0;
  c.requests = 0;
  c.report = { steps: {} };
  const states = [[false, false], [false, true]];
  c.page = {
    locator: selector => selector === '.qz-step'
      ? { count: async () => 2, nth: index => ({ click: async () => { current = index; } }) }
      : selector === '.qz-choice'
        ? {
          evaluateAll: async () => [0, 1].map(choice => ({ choice, type: current === 0 ? 'radio' : 'checkbox', label: `Option ${choice}` })),
          nth: index => ({
            getAttribute: async () => String(states[current][index]),
            click: async () => { assert.equal(c.requests, 2); states[current][index] = !states[current][index]; }
          })
        }
        : { waitFor: async () => {}, innerText: async () => submitted ? 'RÉSULTATS DU QUIZ\n100%' : `QUESTION ${current + 1}/2` },
    getByRole: () => ({ click: async () => { submitted++; } }),
    waitForFunction: async () => {}
  };
  vm.runInContext(`requestAssistantSolution = async () => ++requests === 1 ? '{"answers":[{"index":1,"value":"true"}]}' : JSON.stringify({answers:[
    {index:1,value:true},{index:2,value:true},{index:3,value:false}
  ]});`, c);
  const result = await vm.runInContext('solveQuiz(page,{},report)', c);
  assert.equal(result.scorePercent, 100);
  assert.equal(submitted, 1);
  assert.deepEqual(states, [[false, true], [true, false]]);
  assert.equal(c.report.steps.quizAnswers.attempts.length, 2);
});
test('drag answer rejects an unknown target zone', () => {
  const c = load();
  c.controls = [{ index: 0, type: 'drag', options: [{ value: 'O(1)', disabled: false }] }];
  c.response = '{"answers":[{"index":0,"value":"O(n)"}]}';
  assert.throws(() => vm.runInContext('parseQuestionAnswers(response,controls)', c), /Option QCM inconnue/);
});

test('position answers require every mark and finite coordinates within the map', () => {
  const c = load();
  c.controls = [{ index: 0, type: 'position' }, { index: 1, type: 'position' }];
  c.response = JSON.stringify({ answers: [{ index: 0, value: { x: 10, y: 90 } }, { index: 1, value: { x: 80, y: 20 } }] });
  assert.equal(vm.runInContext('parseQuestionAnswers(response, controls).length', c), 2);
  for (const value of [{ x: -1, y: 50 }, { x: 50, y: 101 }, { x: '50', y: 50 }, { x: 50 }, null, 'en haut']) {
    c.response = JSON.stringify({ answers: [{ index: 0, value }, { index: 1, value: { x: 80, y: 20 } }] });
    assert.throws(() => vm.runInContext('parseQuestionAnswers(response, controls)', c), /Position de marque invalide/);
  }
  c.response = '{"answers":[{"index":0,"value":{"x":10,"y":90}}]}';
  assert.throws(() => vm.runInContext('parseQuestionAnswers(response, controls)', c), /incomplètes/);
});

test('lesson justification must meet its minimum word count before editing controls', () => {
  const c = load();
  c.controls = [{ index: 0, type: 'textarea', minWords: 5 }];
  c.response = '{"answers":[{"index":0,"value":"Trop court"}]}';
  assert.throws(() => vm.runInContext('parseQuestionAnswers(response, controls)', c), /5 mots minimum/);
  c.response = '{"answers":[{"index":0,"value":"Une justification complète avec suffisamment de mots."}]}';
  assert.equal(vm.runInContext('parseQuestionAnswers(response, controls).length', c), 1);
});
test('course navigation reloads the destination before processing its state', async () => {
  const c = load(true, true, true, false);
  const calls = [];
  c.page = {
    url: () => 'https://ynov.vimtails.fr/events/test/exercises/1',
    waitForURL: async predicate => {
      assert.equal(predicate(new URL('https://ynov.vimtails.fr/events/test/exercises/1')), false);
      assert.equal(predicate(new URL('https://ynov.vimtails.fr/events/test/exercises/2')), true);
      calls.push('url');
    },
    reload: async () => { calls.push('reload'); }
  };
  c.button = { click: async () => { calls.push('click'); } };
  await vm.runInContext('clickCourseNavigation(page,button)', c);
  assert.deepEqual(calls, ['click', 'url', 'reload']);
});
test('completed exercise is ready even though submit is disabled', async () => {
  const c = load(true, false);
  c.document = {
    body: { innerText: 'STATUT\nCOMPLÉTÉ' },
    querySelector: selector => selector === '.ex-status' ? { innerText: 'COMPLÉTÉ' } : null,
    querySelectorAll: () => []
  };
  let ready;
  c.page = { waitForFunction: async predicate => { ready = predicate(); } };
  await vm.runInContext('waitForNextState(page)', c);
  assert.equal(ready, true);
});

test('Git terminal is ready without a Go editor and unknown page timeouts include diagnostics', async () => {
  const c = load(true, false);
  const input = { getClientRects: () => [1], readOnly: false, disabled: false };
  c.document = {
    body: { innerText: 'Terminal Git' },
    querySelector: selector => selector === 'app-git-terminal input.gt__input' ? input : null,
    querySelectorAll: selector => selector === 'button' ? [{ getClientRects: () => [1], innerText: 'Vérifier' }] : []
  };
  let ready;
  c.page = { waitForFunction: async predicate => { ready = predicate(); } };
  await vm.runInContext('waitForNextState(page)', c);
  assert.equal(ready, true);
  c.page = {
    waitForFunction: async () => { throw Object.assign(new Error('Timeout 60000ms'), { name: 'TimeoutError' }); },
    evaluate: async () => ({ url: 'https://ynov.vimtails.fr/events/test', controls: [], text: 'Type inconnu' })
  };
  await assert.rejects(vm.runInContext('waitForNextState(page)', c), error => {
    assert.equal(error.code, 'YQUEST_PAGE_NOT_READY');
    assert.equal(error.pageState.text, 'Type inconnu');
    assert.match(error.message, /https:\/\/ynov.vimtails.fr\/events\/test/);
    return true;
  });
});

test('Git plans require single simulator commands before touching the terminal', () => {
  const c = load();
  c.response = JSON.stringify({ commands: ['ls', 'git init', 'git add .', 'git commit -m "feat(site): add initial website"'] });
  assert.equal(vm.runInContext('parseGitCommands(response).length', c), 4);
  for (const commands of [[], ['git init\ngit add .'], ['git init && git add .'], ['node script.js'],
    ['git status; rm -rf .'], [true], [' git status\u0000'], Array(31).fill('ls')]) {
    c.response = JSON.stringify({ commands });
    assert.throws(() => vm.runInContext('parseGitCommands(response)', c), /Plan Git invalide/);
  }
});

test('Git action plans preserve edit and command order and reject invalid edits before execution', () => {
  const c = load();
  c.response = JSON.stringify({ actions: [
    { type: 'edit', path: 'index.html', replacements: [{ oldText: '8h à 18h', newText: '7h30 à 19h' }] },
    { type: 'command', command: 'git add index.html' },
    { type: 'command', command: 'git commit -m "fix(site): update opening hours"' }
  ] });
  assert.deepEqual(Array.from(vm.runInContext('parseGitPlan(response)', c), action => action.type), ['edit', 'command', 'command']);
  c.response = '{"commands":["git status"]}';
  assert.equal(vm.runInContext('parseGitPlan(response)[0].command', c), 'git status');
  for (const edit of [
    { path: '../index.html', replacements: [{ oldText: 'a', newText: 'b' }] },
    { path: 'C:/index.html', content: 'a', before: '' },
    { path: '/index.html', content: 'a', before: '' },
    { path: 'index.html', replacements: [{ oldText: '', newText: 'b' }] },
    { path: 'index.html', replacements: [{ oldText: 'a', newText: null }] },
    { path: 'index.html', content: 'a' },
    { path: 'index.html', replacements: [], before: '', content: 'a' }
  ]) {
    c.response = JSON.stringify({ actions: [{ type: 'command', command: 'git status' }, { type: 'edit', ...edit }] });
    assert.throws(() => vm.runInContext('parseGitPlan(response)', c), /Plan Git invalide/);
  }
});

test('empty Git plans request verification rather than more actions, including assistant source metadata', () => {
  const c = load();
  for (const response of ['{"actions":[],"source":"[7]"}', '{"commands":[]}']) {
    c.response = response;
    assert.equal(vm.runInContext('parseGitPlan(response).length', c), 0);
  }
  c.response = '{"source":"[7]"}';
  assert.throws(() => vm.runInContext('parseGitPlan(response)', c), /Plan Git invalide/);
});

test('Git branch-switch confirmations on stderr are informational but real errors still fail', () => {
  const c = load();
  for (const [command, text, expected] of [
    ['git switch theme-sombre', "Switched to branch 'theme-sombre'", true],
    ['git switch main', "Already on 'main'", true],
    ['git checkout -b theme', "Switched to a new branch 'theme'", true],
    ['git switch absent', 'fatal: invalid reference: absent', false],
    ['git switch main', "Switched to branch 'main'\nfatal: unexpected failure", false],
    ['git switch main', 'error: Your local changes would be overwritten', false],
    ['git status', "Switched to branch 'main'", false]
  ]) {
    c.command = command; c.text = text;
    assert.equal(vm.runInContext('isInformationalGitStderr(command,text)', c), expected);
  }
});

test('an empty Git plan succeeds only after YQuest accepts the result', async () => {
  for (const accepted of [true, false]) {
    const c = load();
    c.accepted = accepted;
    c.report = { steps: {} };
    await vm.runInContext(`
      globalThis.validations=0;
      readGitInstructions=async()=>'';
      requestAssistantSolution=async()=>' {"actions":[],"source":"[7]"}';
      runGitCommand=async()=>{throw new Error('No command expected');};
      validateInterface=async()=>{
        validations++;
        if(!accepted)throw Object.assign(new Error('Objectif Git incomplet'),{code:'YQUEST_VALIDATION_FAILED'});
        return {accepted:true};
      };
    `, c);
    const run = vm.runInContext('solveGitExercise({}, {}, report)', c);
    if (accepted) assert.equal((await run).success, true);
    else await assert.rejects(run, { code: 'YQUEST_VALIDATION_FAILED' });
    assert.equal(c.validations, accepted ? 1 : 3);
    assert.equal(c.report.steps.git.success, accepted);
  }
});

test('Git replacements preserve unrelated Unicode and reject ambiguous or stale file contents', () => {
  const c = load();
  c.before = '<p>Café ☕</p>\n\n<p>de 8h à 18h.</p>\n';
  c.action = { path: 'index.html', replacements: [{ oldText: 'de 8h à 18h.', newText: 'de 7h30 à 19h.' }] };
  assert.equal(vm.runInContext('applyGitFileEdit(before,action)', c), c.before.replace('de 8h à 18h.', 'de 7h30 à 19h.'));
  for (const oldText of ['absent', '<p>']) {
    c.action = { path: 'index.html', replacements: [{ oldText, newText: 'nouveau' }] };
    assert.throws(() => vm.runInContext('applyGitFileEdit(before,action)', c), /absent ou ambigu/);
  }
  c.action = { path: 'index.html', before: 'ancienne version', content: 'nouveau' };
  assert.throws(() => vm.runInContext('applyGitFileEdit(before,action)', c), /changé depuis/);
});

test('Git solver saves file edits before staging, committing and validating', async () => {
  const c = load();
  c.report = { steps: {} };
  vm.runInContext(`
    globalThis.order = [];
    readGitInstructions = async () => 'Consignes et fichiers complets';
    requestAssistantSolution = async () => JSON.stringify({actions:[
      {type:'edit',path:'index.html',replacements:[{oldText:'8h',newText:'7h30'}]},
      {type:'command',command:'git add index.html'},
      {type:'command',command:'git commit -m "fix(site): update opening hours"'}
    ]});
    editGitFile = async (page,action,result) => {order.push('edit+save');result.fileEdits.push({path:action.path,saved:true});};
    runGitCommand = async (page,command) => {order.push(command);return {command,success:true};};
    validateInterface = async () => {order.push('verify');return {accepted:true};};
  `, c);
  const result = await vm.runInContext('solveGitExercise({}, {}, report)', c);
  assert.equal(result.success, true);
  assert.equal(result.fileEdits[0].saved, true);
  assert.deepEqual(Array.from(c.order), ['edit+save', 'git add index.html', 'git commit -m "fix(site): update opening hours"', 'verify']);
});

test('Git solver corrects a rejected command using the updated page without replaying prior commands', async () => {
  const c = load();
  c.report = { steps: {} };
  vm.runInContext(`
    globalThis.executed = []; globalThis.prompts = []; globalThis.validations = 0;
    readGitInstructions = async () => JSON.stringify({ executed });
    requestAssistantSolution = async (assistant, prompt, format) => {
      prompts.push({prompt, format});
      return JSON.stringify({commands:prompts.length === 1 ? ['ls', 'git bad-option', 'git init'] : ['git init']});
    };
    runGitCommand = async (page, command) => {
      executed.push(command);
      return { command, success: command !== 'git bad-option', output: command === 'git bad-option' ? 'unknown command' : 'ok' };
    };
    validateInterface = async () => { validations++; return { accepted: true }; };
  `, c);
  const result = await vm.runInContext('solveGitExercise({}, {}, report)', c);
  assert.equal(result.success, true);
  assert.deepEqual(Array.from(c.executed), ['ls', 'git bad-option', 'git init']);
  assert.equal(c.validations, 1);
  assert.equal(c.report.steps.git.attempts.length, 2);
  assert.match(c.prompts[1].prompt, /unknown command/);
  assert.ok(c.prompts.every(prompt => prompt.format === 'git'));
});

test('main routes the Git terminal to its solver without reading or inserting Go', async () => {
  const c = load();
  await vm.runInContext(`
    connectToTarget = async () => ({ browser: { close: async () => {} }, pagePrincipale: {} });
    continueToNextExercise = async () => ({ detected:false, clicked:false });
    continueToNextChapter = async () => ({ detected:false, clicked:false });
    discoverAssistant = async () => ({});
    isGitExercise = async () => true;
    globalThis.gitCalls = 0;
    solveGitExercise = async () => { gitCalls++; };
    extractInstructions = async () => { throw new Error('Go must not be used'); };
    main({ maxUnits:1 });
  `, c);
  assert.equal(c.gitCalls, 1);
  assert.equal(c.reports[0].status, 'success');
  assert.equal(c.reports[0].exercisesCompleted, 1);
});

for (const language of ['JavaScript','Python','PostgreSQL','TypeScript','HTML & CSS']) {
  test(`main routes ${language} to the file workspace without the Go reset or formatter`, async () => {
    const c=load();
    c.workspaceDescription={label:language,files:[],editorCount:1};
    c.workspaceCalls=0;
    c.workspaceSolver=async()=>{c.workspaceCalls++;return{success:true};};
    await vm.runInContext(`
      connectToTarget=async()=>({browser:{close:async()=>{}},pagePrincipale:{}});
      continueToNextExercise=async()=>({clicked:false});
      continueToNextChapter=async()=>({clicked:false});
      discoverAssistant=async()=>({});
      extractInstructions=async()=>{throw new Error('Chemin Go interdit');};
      prepareGoSolution=()=>{throw new Error('gofmt interdit');};
      resetEditor=async()=>{throw new Error('Reset Go interdit');};
      main({maxUnits:1});
    `,c);
    assert.equal(c.workspaceCalls,1);
    assert.equal(c.reports[0].status,'success');
    assert.equal(c.reports[0].exercisesCompleted,1);
  });
}
test('stored perfect quiz score returns to course without retaking the quiz', async () => {
  const c = load(true, true, false);
  let returned = false;
  const back = { isVisible: async () => true, isEnabled: async () => true, click: async () => { returned = true; } };
  c.page = {
    locator: selector => selector === 'body' ? { innerText: async () => 'DERNIER SCORE\n8/8\nREFAIRE LE QUIZ' }
      : { first: () => ({ isVisible: async () => false }) },
    getByRole: (role, options) => ({ filter: () => ({ first: () => options.name.test('RETOUR AU PARCOURS') ? back : { isVisible: async () => false } }) }),
    getByText: () => ({ waitFor: async () => {} })
  };
  const result = await vm.runInContext('continueCourse(page)', c);
  assert.equal(result.action, 'return_to_course');
  assert.equal(returned, true);
});
test('unsupported code language is rejected before extracting or replacing code', async () => {
  const c = load();
  c.page = { locator: selector => {
    assert.equal(selector, '.code-identity__lang');
    return { first: () => ({ count: async () => 1, innerText: async () => 'Python' }) };
  } };
  await assert.rejects(vm.runInContext('extractInstructions(page)', c), /langage n’est pas pris en charge/);
});

test('visualization prompt uses Consignes and the complete source, never editor main text', async () => {
  const c = load();
  const source = 'package main\nfunc lireCarte() {}\nfunc ParcoursProfondeur() {}';
  c.source = source;
  vm.runInContext('readCompleteEditorSource = async () => source; readExerciseInstructions = async () => "Mission : écrire un DFS avec viz.Visit.";', c);
  c.page = {
    locator: selector => selector === '[role="dialog"].vn:visible' ? { isVisible: async () => false } : ({ first: () => {
      if (selector === '.code-identity__lang') return { count: async () => 1, innerText: async () => 'Go · visualisation' };
      if (selector === '[role="dialog"].vn:visible') return { isVisible: async () => false };
      assert.equal(selector, '.code-wb__docs-body:visible');
      return { count: async () => 1, waitFor: async () => {}, innerText: async () => 'Mission : écrire un DFS avec viz.Visit.' };
    } }),
    getByRole: () => ({ filter: () => ({ first: () => ({ isVisible: async () => true, click: async () => {} }) }) })
  };
  const prompt = await vm.runInContext('extractInstructions(page)', c);
  assert.match(prompt, /Mission : écrire un DFS/);
  assert.ok(prompt.includes(source));
  assert.match(prompt, /protocole de visualisation/);
});

test('Consignes opens collapsed documentation and waits for its projected content instead of reading the course', async () => {
  const c = load();
  const events = [];
  let collapsed = true;
  let selected = false;
  let reads = 0;
  const empty = { isVisible: async () => false, count: async () => 0 };
  c.page = {
    locator: selector => ({ first() { return this; },
      ...empty,
      ...(selector.startsWith('.code-wb__docs-rail-expand:visible') ? {
        isVisible: async () => collapsed, click: async () => { events.push('expand'); collapsed = false; }
      } : selector.startsWith('[wbDocsInstructions], [wbDocsCourse], [wbDocsSolution]') ? { count: async () => 1 }
        : selector === '[wbDocsInstructions]:visible' ? {
          count: async () => { reads++; return selected && reads >= 3 ? 1 : 0; },
          innerText: async () => 'Mission\nConstruire NouvelleCarte et ses trois méthodes.\nCe qui est vérifié\nDouze cartes invalides.'
        } : {})
    }),
    getByRole: () => ({ filter() { return this; }, first() { return this; },
      isVisible: async () => !collapsed, click: async () => { events.push('consignes'); selected = true; }
    })
  };
  c.report = { steps: {} };
  const text = await vm.runInContext('readExerciseInstructions(page,report)', c);
  assert.match(text, /Douze cartes invalides/);
  assert.deepEqual(events, ['expand', 'consignes']);
  assert.equal(reads, 3);
  assert.equal(c.report.steps.instructions.selector, '[wbDocsInstructions]:visible');
  assert.equal(c.report.steps.instructions.expanded, true);
});

test('Consignes timeout reports the panels and does not substitute the course or editor', async () => {
  const c = load();
  const forbidden = [];
  c.page = {
    url: () => 'https://ynov.vimtails.fr/events/algorithmie-intermediaire/exercises/1216',
    locator: selector => ({ first() { return this; }, isVisible: async () => false,
      count: async () => selector === '[wbDocsInstructions], [wbDocsCourse], [wbDocsSolution]' ? 1 : 0,
      innerText: async () => { forbidden.push(selector); return 'Cours, pas les consignes'; },
      evaluateAll: async () => [{ class: 'pg-docs', visible: false, characters: 1400 }]
    }),
    getByRole: () => ({ filter() { return this; }, first() { return this; }, isVisible: async () => false })
  };
  c.report = { steps: {} };
  await assert.rejects(vm.runInContext('readExerciseInstructions(page,report,{timeoutMs:2000})', c), { code: 'YQUEST_INSTRUCTIONS_NOT_READY' });
  assert.deepEqual(forbidden, []);
  assert.equal(c.report.steps.instructions.success, false);
  assert.match(c.report.steps.instructions.pageUrl, /1216$/);
  assert.equal(c.report.steps.instructions.panels.length, 1);
});

test('invalid interrupted source is backed up before restoring the starter', async () => {
  const c = load();
  c.savedFiles = [];
  let code = 'package main\nimport (\n"encoding/j';
  const restored = 'package main\nfunc lireCarte() {}\nfunc main() {}';
  let confirmOpen = false;
  const reset = { isVisible: async () => true, click: async () => { assert.equal(c.savedFiles.length,1); confirmOpen = true; } };
  const confirm = {
    isVisible: async () => confirmOpen,
    getByRole: () => ({ click: async () => { code = restored; confirmOpen = false; } })
  };
  c.page = {
    url: () => 'https://ynov.vimtails.fr/events/test/exercises/1',
    locator: selector => selector === 'textarea.input-textarea'
      ? { first: () => ({ count: async () => 1, inputValue: async () => code }) }
      : { filter: () => ({ first: () => confirm }) },
    getByRole: () => ({ filter: () => ({ first: () => reset }) }),
    waitForFunction: async () => {}
  };
  c.report = { steps: {} };
  const result = await vm.runInContext('readCompleteEditorSource(page,report)',c);
  assert.equal(result,restored);
  assert.equal(JSON.parse(c.savedFiles[0].data).code,'package main\nimport (\n"encoding/j');
  assert.equal(c.report.steps.sourceRecovery.success,true);
});

test('connection to a tutorial does not require the Assistant panel', async () => {
  const c = load();
  c.fakePage = { isClosed: () => false, url: () => 'https://ynov.vimtails.fr/yquest/test', title: async () => 'YQuest', locator: selector => {
    assert.equal(selector, 'body', 'La connexion ne doit pas chercher le panneau Assistant');
    return { waitFor: async () => {} };
  } };
  c.fakeBrowser = { contexts: () => [{ pages: () => [c.fakePage] }], close: async () => {} };
  // Inject the real connection path, keeping the existing test isolation.
  const original = require('playwright').chromium.connectOverCDP;
  require('playwright').chromium.connectOverCDP = async () => c.fakeBrowser;
  try {
    c.connectionReport = { steps: {} };
    const result = await vm.runInContext('connectToTarget(connectionReport, { chooseCourse: false })',c);
    assert.equal(result.pagePrincipale,c.fakePage);
    assert.equal(c.connectionReport.assistantPanel,undefined);
  } finally {
    require('playwright').chromium.connectOverCDP = original;
  }
});

test('assistant waits for complete structured JSON and ignores its prompt example', async () => {
  const c = load();
  const partial = '{"actions":[{"type":"command"';
  const complete = '{"actions":[{"type":"command","command":"git status"}]}';
  let reads = 0;
  let sent = false;
  let prompt;
  const input = { waitFor: async () => {}, focus: async () => {}, fill: async text => { prompt = text; }, press: async () => { sent = true; } };
  c.page = {
    locator: selector => selector === 'body' ? { innerText: async () => sent ? prompt : '' } :
      selector === 'pre code, pre' ? { allTextContents: async () => sent ? [++reads < 12 ? partial : complete] : [] } : { first: () => input },
    getByRole: () => ({ isVisible: async () => false })
  };
  assert.equal(await vm.runInContext("requestAssistantSolution(page, 'exercise', 'git')", c), complete);
  assert.ok(reads >= 12);
});

test('a visible YQuest refusal stops Git before a command or keyboard event is sent', async () => {
  const c = load();
  const fail = async () => assert.fail('Unexpected terminal input');
  const input = { waitFor: async () => {}, fill: fail, press: fail };
  const terminal = { locator: () => ({ first: () => input }) };
  c.page = { locator: selector => selector === 'app-git-terminal' ? terminal : {
    allTextContents: async () => ['Saisie automatique refusée : une IA peut t’aider.']
  } };
  await assert.rejects(vm.runInContext('runGitCommand(page, "ls")', c), { code: 'ASSISTANT_AUTOMATION_REFUSED' });
});
