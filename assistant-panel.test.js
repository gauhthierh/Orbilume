'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readDockedSidebar, ensureAssistantPanel, openMacAssistant } = require('./assistant-panel');

test('a hidden assistant with a cached viewport is not considered deployed', async () => {
  const page = { evaluate: async () => ({ outer: 945, inner: 919 }) };
  const browser = { contexts: () => [{ pages: () => [{
    url: () => 'https://www.perplexity.ai/sidecar',
    evaluate: async () => ({ width: 450, height: 914 })
  }] }] };
  assert.equal(await readDockedSidebar(browser, page), null);
});

test('a deployed assistant must occupy space beside the main page', async () => {
  const page = { evaluate: async () => ({ outer: 945, inner: 469 }) };
  const browser = { contexts: () => [{ pages: () => [{
    url: () => 'https://www.perplexity.ai/sidecar/search/test',
    evaluate: async () => ({ width: 450, height: 914 })
  }] }] };
  assert.equal((await readDockedSidebar(browser, page)).width, 450);
});

test('native Assistant button is clicked once, then deployment is verified', async () => {
  let reads = 0;
  let clicks = 0;
  const report = {};
  const page = { bringToFront: async () => {}, title: async () => 'YQuest' };
  await ensureAssistantPanel({}, page, report, {
    readLayout: async () => ++reads >= 3 ? { url: 'https://www.perplexity.ai/sidecar', width: 450 } : null,
    open: title => { assert.equal(title, 'YQuest'); clicks++; }, wait: async () => {}
  });
  assert.equal(clicks, 1);
  assert.equal(report.assistantPanel.open, true);
});

test('an already deployed panel is not toggled closed', async () => {
  const page = { bringToFront: async () => {} };
  const result = await ensureAssistantPanel({}, page, {}, {
    readLayout: async () => ({ url: 'https://www.perplexity.ai/sidecar', width: 450 }),
    open: () => { throw new Error('Must not click'); }
  });
  assert.equal(result.clicked, false);
});

test('a click without actual deployment stops before any assistant request', async () => {
  let time = 0;
  const page = { bringToFront: async () => {}, title: async () => 'YQuest' };
  await assert.rejects(ensureAssistantPanel({}, page, {}, {
    readLayout: async () => null, open: () => {}, now: () => time += 10000, wait: async () => {}
  }), /Aucune requête envoyée/);
});

test('Mac automatic mode opens the native shortcut once and confirms actual deployment', async () => {
  let reads = 0;
  let opens = 0;
  const report = {};
  const result = await ensureAssistantPanel({}, { bringToFront: async () => {}, title: async () => 'YQuest' }, report, {
    platform: 'darwin', mode: 'auto', readLayout: async () => ++reads >= 3 ? { url: 'https://www.perplexity.ai/sidecar', width: 480 } : null,
    open: async title => { assert.equal(title, 'YQuest'); opens++; return { clicked: true, method: 'macos-shortcut' }; }, wait: async () => {}
  });
  assert.equal(opens, 1);
  assert.equal(result.open, true);
  assert.equal(result.platform, 'darwin');
  assert.equal(result.method, 'macos-shortcut');
});

test('Mac opener passes the page title as data and tries the toolbar before the shortcut', () => {
  const title = 'YQuest "quoted" $()';
  const calls = [];
  const result = openMacAssistant(title, { run: (file, args, options) => {
    calls.push({ file, args, options });
    return { status: 0, stdout: 'macos-toolbar\n' };
  } });
  assert.equal(calls[0].file, '/usr/bin/osascript');
  assert.deepEqual(calls[0].args, ['-l', 'AppleScript', '-', title, 'auto']);
  assert.match(calls[0].options.input, /keystroke "a" using \{option down\}/);
  assert.match(calls[0].options.input, /perform action "AXRaise"/);
  assert.match(calls[0].options.input, /perform action "AXPress"/);
  assert.match(calls[0].options.input, /elementRole is "AXWebArea" then return missing value/);
  assert.equal(calls[0].options.input.includes(title), false);
  assert.equal(result.method, 'macos-toolbar');
});

test('Mac fallback requests only the shortcut and rejects an unconfirmed native action', () => {
  const result = openMacAssistant('YQuest', { strategy: 'shortcut', run: (_file, args) => {
    assert.equal(args.at(-1), 'shortcut');
    return { status: 0, stdout: 'macos-shortcut\n' };
  } });
  assert.equal(result.method, 'macos-shortcut');
  assert.throws(() => openMacAssistant('YQuest', { run: () => ({ status: 0, stdout: '' }) }),
    { code: 'MAC_ASSISTANT_OPEN_FAILED' });
});

test('Mac falls back to the shortcut after an ineffective toolbar click, sequentially', async () => {
  const actions = [];
  let time = 0;
  let deployed = false;
  const report = {};
  await ensureAssistantPanel({}, { bringToFront: async () => {}, title: async () => 'YQuest' }, report, {
    platform: 'darwin', mode: 'auto', now: () => time, wait: async ms => { time += ms; },
    readLayout: async () => deployed ? { width: 480, url: 'https://www.perplexity.ai/sidecar' } : null,
    open: async () => { actions.push('toolbar'); return { clicked: true, method: 'macos-toolbar' }; },
    fallback: async () => {
      assert.ok(time >= 8000);
      actions.push('shortcut'); deployed = true;
      return { clicked: true, method: 'macos-shortcut' };
    }
  });
  assert.deepEqual(actions, ['toolbar', 'shortcut']);
  assert.equal(report.assistantPanel.open, true);
  assert.deepEqual(report.assistantPanel.attempts.map(attempt => attempt.method), ['macos-toolbar', 'macos-shortcut']);
});

test('a slowly opening Mac toolbar is never toggled closed by the fallback', async () => {
  let time = 0;
  await ensureAssistantPanel({}, { bringToFront: async () => {}, title: async () => 'YQuest' }, {}, {
    platform: 'darwin', mode: 'auto', now: () => time, wait: async ms => { time += ms; },
    readLayout: async () => time >= 7000 ? { width: 480 } : null,
    open: () => ({ clicked: true, method: 'macos-toolbar' }),
    fallback: () => { throw new Error('Already opened'); }
  });
  assert.equal(time, 7000);
});

test('deployment failure retains native attempts and observed layout in the report', async () => {
  let time = 0;
  const report = {};
  await assert.rejects(ensureAssistantPanel({}, { bringToFront: async () => {}, title: async () => 'YQuest' }, report, {
    platform: 'darwin', mode: 'auto', now: () => time, wait: async ms => { time += ms; },
    readLayout: async (_browser, _page, diagnostics) => {
      Object.assign(diagnostics, { main: { outer: 1200, inner: 1200 }, candidates: [] });
      return null;
    },
    open: () => ({ method: 'macos-toolbar' }), fallback: () => ({ method: 'macos-shortcut' })
  }), { code: 'ASSISTANT_PANEL_NOT_OPEN' });
  assert.equal(report.assistantPanel.attempts.length, 2);
  assert.equal(report.assistantPanel.diagnostics.main.inner, 1200);
  assert.equal(report.assistantPanel.success, false);
  assert.match(report.assistantPanel.error, /Aucune requête envoyée/);
});

test('different zoom on YQuest and the sidebar still confirms a docked panel', async () => {
  const page = { evaluate: async () => ({ outer: 1200, inner: 960, pixelRatio: 1.5 }) };
  const browser = { contexts: () => [{ pages: () => [{
    url: () => 'https://www.perplexity.ai/sidecar',
    evaluate: async () => ({ width: 480, height: 800, pixelRatio: 2, visible: true, focused: false })
  }] }] };
  assert.equal((await readDockedSidebar(browser, page)).detection, 'docked');
});

test('an overlay requires positive visibility and focus, not a cached viewport', async () => {
  const page = { evaluate: async () => ({ outer: 1200, inner: 1200, pixelRatio: 2 }) };
  const view = { width: 480, height: 800, pixelRatio: 2, visible: true, focused: false };
  const browser = { contexts: () => [{ pages: () => [{
    url: () => 'https://www.perplexity.ai/sidecar', evaluate: async () => view
  }] }] };
  assert.equal(await readDockedSidebar(browser, page), null);
  view.focused = true;
  assert.equal((await readDockedSidebar(browser, page)).detection, 'focused-overlay');
  view.visible = false;
  assert.equal(await readDockedSidebar(browser, page), null);
});

test('a hidden sidecar cannot be confirmed by another panel taking up space', async () => {
  const page = { evaluate: async () => ({ outer: 1200, inner: 720 }) };
  const browser = { contexts: () => [{ pages: () => [{
    url: () => 'https://www.perplexity.ai/sidecar',
    evaluate: async () => ({ width: 480, height: 800, visible: false, focused: false })
  }] }] };
  assert.equal(await readDockedSidebar(browser, page), null);
});

test('Mac permission rejection opens system settings and reports the required initial grant', () => {
  const calls = [];
  assert.throws(() => openMacAssistant('YQuest', { run: (file, args) => {
    calls.push({ file, args });
    return file.endsWith('osascript') ? { status: 1, stderr: 'osascript is not allowed to send keystrokes. (1002)' } : { status: 0 };
  } }), error => error.code === 'MAC_AUTOMATION_PERMISSION_REQUIRED' && /Accessibilité.*Automatisation/.test(error.message));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].file, '/usr/bin/open');
  assert.match(calls[1].args[0], /Privacy_Accessibility/);
});

test('Mac native errors are distinguished from missing permissions', async () => {
  assert.throws(() => openMacAssistant('YQuest', { run: () => ({ status: 1, stderr: 'Fenetre YQuest introuvable dans Comet.' }) }),
    error => error.code === 'MAC_ASSISTANT_OPEN_FAILED' && /Fenetre YQuest/.test(error.message));
  const report = {};
  await assert.rejects(ensureAssistantPanel({}, { bringToFront: async () => {}, title: async () => 'YQuest' }, report, {
    platform: 'darwin', mode: 'auto', readLayout: async () => null,
    open: () => { throw Object.assign(new Error('Permission initiale requise'), { code: 'MAC_AUTOMATION_PERMISSION_REQUIRED' }); }
  }), { code: 'MAC_AUTOMATION_PERMISSION_REQUIRED' });
  assert.equal(report.assistantPanel.success, false);
  assert.equal(report.assistantPanel.errorCode, 'MAC_AUTOMATION_PERMISSION_REQUIRED');
});

test('Mac manual mode remains available without toggling the panel', async () => {
  let reads = 0;
  const result = await ensureAssistantPanel({}, { bringToFront: async () => {} }, {}, {
    platform: 'darwin', mode: 'manual', readLayout: async () => ++reads === 2 ? { url: 'https://www.perplexity.ai/sidecar', width: 480 } : null,
    open: () => { throw new Error('Manual mode must not trigger automation'); }, wait: async () => {}
  });
  assert.equal(result.clicked, false);
});

test('Mac Automation denial opens the Automation settings pane', () => {
  const calls = [];
  assert.throws(() => openMacAssistant('YQuest', { run: (file, args) => {
    calls.push({file, args});
    return file.endsWith('osascript') ? { status: 1, stderr: 'Not authorized to send Apple events (-1743)' } : { status: 0 };
  } }), error => error.code === 'MAC_AUTOMATION_PERMISSION_REQUIRED');
  assert.match(calls[1].args[0], /Privacy_Automation/);
});
