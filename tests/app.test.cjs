'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { DEFAULTS, validateSettings, saveSettings, readSettings } = require('../app/settings.cjs');
const { RunControl, isCancellation } = require('../app/control.cjs');
const { Sessions } = require('../app/sessions.cjs');
const { findCometExecutable } = require('../startup');
const { ensureAssistantPanel } = require('../assistant-panel');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'comet-test-'));
  const sessions = new Sessions(directory, (file, options) => {
    const child = fork(file, [], { ...options, stdio: ['ignore','ignore','ignore','ipc'] });
    child.postMessage = value => child.send(value);
    return child;
  });
  t.after(async () => { await sessions.shutdown(); fs.rmSync(directory,{recursive:true,force:true}); });
  return { directory, sessions };
}
async function until(sessions, predicate) {
  const abort = AbortSignal.timeout(12000);
  while (!predicate(sessions.snapshot())) await once(sessions,'change',{signal:abort});
}
test('settings reject remote endpoints and malformed execution limits', () => {
  for (const cdpUrl of ['http://evil.test:9222','http://127.0.0.1.evil.test:9222','file:///tmp/socket','http://u:p@localhost:9222','https://localhost:9222']) assert.throws(()=>validateSettings({...DEFAULTS,cdpUrl}));
  for (const maxUnits of [-1,1.5,'2',1001]) assert.throws(()=>validateSettings({...DEFAULTS,maxUnits}));
  assert.equal(validateSettings({...DEFAULTS,cdpUrl:'ws://localhost:9222/devtools/browser/id'}).maxUnits,1);
});
test('settings persist without unknown properties and recover from corrupt JSON', t => {
  const {directory}=fixture(t);
  saveSettings(directory,{...DEFAULTS,executable:'/a path/Comet',unknown:'ignored'});
  assert.equal(readSettings(directory).executable,'/a path/Comet');
  assert.equal(readSettings(directory).unknown,undefined);
  fs.writeFileSync(path.join(directory,'settings.json'),'{broken');
  assert.deepEqual(readSettings(directory), { ...DEFAULTS, telemetryEnabled: false });
});
test('browser discovery handles Windows, macOS and explicit Linux executables', () => {
  assert.equal(findCometExecutable({platform:'win32',env:{LOCALAPPDATA:'C:\\Users\\Test\\AppData\\Local'},exists:p=>p.startsWith('C:\\Users')}),'C:\\Users\\Test\\AppData\\Local\\Perplexity\\Comet\\Application\\comet.exe');
  assert.equal(findCometExecutable({platform:'darwin',env:{},exists:p=>p.startsWith('/Applications/')}),'/Applications/Comet.app/Contents/MacOS/Comet');
  assert.equal(findCometExecutable({platform:'linux',env:{COMET_EXECUTABLE:'/opt/custom/comet'},exists:()=>true}),'/opt/custom/comet');
  assert.throws(()=>findCometExecutable({platform:'linux',env:{},exists:()=>false}),/Linux/);
});
test('pause happens at a checkpoint and stop releases a paused worker', async () => {
  const statuses=[];const control=new RunControl(status=>statuses.push(status));
  control.pause();assert.deepEqual(statuses,['pausing']);
  let passed=false;const waiting=control.checkpoint().then(()=>{passed=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(passed,false);
  assert.equal(statuses.at(-1),'paused');control.resume();await waiting;assert.equal(passed,true);
  control.pause();const stopped=assert.rejects(control.checkpoint(),{name:'AbortError'});control.stop();await stopped;
});
test('manual assistant mode waits for a docked panel without a native Windows call', async () => {
  if (process.platform==='win32') return;
  let count=0;
  const report={};
  await ensureAssistantPanel({}, {bringToFront:async()=>{}}, report, {mode:'manual',readLayout:async()=>++count===2?{url:'https://www.perplexity.ai/sidecar',width:400}:null,wait:async()=>{}});
  assert.equal(report.assistantPanel.clicked,false);
});
test('a real worker completes a demo and saves a report that survives restart', async t => {
  const {directory,sessions}=fixture(t);
  const started=sessions.start('demo',DEFAULTS);
  assert.throws(()=>sessions.start('demo',DEFAULTS),/déjà/);
  await until(sessions,s=>s?.status==='success'&&!sessions.busy);
  const saved=sessions.read(started.id);
  assert.equal(saved.report.demo,true);assert.equal(saved.report.exercisesCompleted,1);
  assert.equal(new Sessions(directory,()=>{}).history()[0].status,'success');
});
test('course selection validates the current choice and can be cancelled', async t => {
  const {sessions}=fixture(t);
  sessions.start('demo',{...DEFAULTS,startMode:'choose'});
  await until(sessions,s=>s?.status==='choosing');
  const courseId=sessions.snapshot().courses.id;
  assert.throws(()=>sessions.command('select',{id:courseId,index:99}),/invalide/);
  assert.throws(()=>sessions.command('select',{id:courseId+1,index:0}),/invalide/);
  sessions.command('stop');await until(sessions,s=>s?.status==='cancelled'&&!sessions.busy);
  assert.equal(sessions.history()[0].status,'cancelled');
});
test('valid course selection resumes, pause and stop remain responsive', async t => {
  const {sessions}=fixture(t);
  sessions.start('demo',{...DEFAULTS,startMode:'choose',maxUnits:0});
  await until(sessions,s=>s?.status==='choosing');
  sessions.command('select',{id:sessions.snapshot().courses.id,index:0});
  await until(sessions,s=>s?.status==='running');sessions.command('pause');
  await until(sessions,s=>s?.status==='paused');
  sessions.command('resume');await until(sessions,s=>s?.status==='running');
  sessions.command('stop');await until(sessions,s=>s?.status==='cancelled'&&!sessions.busy);
});
test('a malformed history entry cannot stop Studio or overwrite another report', t => {
  const {directory,sessions}=fixture(t);
  const valid='11111111-1111-1111-1111-111111111111';
  const corrupt='22222222-2222-2222-2222-222222222222';
  for(const id of [valid,corrupt])fs.mkdirSync(path.dirname(sessions.file(id)),{recursive:true});
  fs.writeFileSync(sessions.file(valid),JSON.stringify({id:valid,status:'success',startedAt:'2026-01-01T00:00:00Z'}));
  fs.writeFileSync(sessions.file(corrupt),JSON.stringify({id:valid,status:'running'}));
  const recovered=new Sessions(directory,()=>{});
  assert.equal(recovered.read(valid).status,'success');
  assert.deepEqual(recovered.history().map(row=>row.id),[valid]);
  assert.throws(()=>recovered.read(corrupt),/Rapport de session/);
});

test('worker progress preserves counters when a notification only changes the phase', t => {
  const {directory}=fixture(t);
  const worker=new EventEmitter();
  worker.postMessage=()=>{};
  const sessions=new Sessions(directory,()=>worker);
  sessions.start('demo',DEFAULTS);
  worker.emit('message',{type:'progress',phase:'validation',exercisesCompleted:4,questionBlocksCompleted:2});
  worker.emit('message',{type:'progress',phase:'finished'});
  assert.equal(sessions.snapshot().exercisesCompleted,4);
  assert.equal(sessions.snapshot().questionBlocksCompleted,2);
  worker.emit('message',{type:'done',report:{status:'success'}});
  worker.emit('exit',0);
  assert.equal(sessions.history()[0].exercisesCompleted,4);
});

test('a failed start message terminates its worker and ignores late events', t => {
  const {directory}=fixture(t);
  const failed=new EventEmitter();
  const next=new EventEmitter();
  let killed=0;
  failed.postMessage=()=>{throw new Error('Canal fermé.');};
  failed.kill=()=>{killed++;};
  next.postMessage=()=>{};
  const workers=[failed,next];
  const sessions=new Sessions(directory,()=>workers.shift());
  assert.throws(()=>sessions.start('demo',DEFAULTS),/Canal fermé/);
  assert.equal(killed,1);
  const active=sessions.start('demo',DEFAULTS);
  failed.emit('message',{type:'done',report:{status:'error'}});
  failed.emit('exit',1);
  assert.equal(sessions.snapshot().id,active.id);
  assert.equal(sessions.snapshot().status,'running');
  next.emit('message',{type:'done',report:{status:'success'}});
  next.emit('exit',0);
});

test('an interrupted session is marked after restart and report paths cannot escape', t => {
  const {directory,sessions}=fixture(t);const id='11111111-1111-1111-1111-111111111111';
  fs.mkdirSync(path.dirname(sessions.file(id)),{recursive:true});
  fs.writeFileSync(sessions.file(id),JSON.stringify({id,status:'running',startedAt:'2026-01-01T00:00:00Z'}));
  const recovered=new Sessions(directory,()=>{});
  assert.equal(recovered.read(id).status,'interrupted');
  assert.throws(()=>recovered.read('../../settings.json'),/invalide/);
});

test('timed Voltaire, 7Speaking and YQuest runs have independent commands, deadlines and reports', t => {
  const { directory } = fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-12-14T16:00:00Z') });
  const children = [];
  const sessions = new Sessions(directory, (_file, { cwd }) => {
    const child = new EventEmitter();
    child.cwd = cwd;
    child.messages = [];
    child.postMessage = message => child.messages.push(message);
    child.kill = () => child.emit('exit', 0);
    children.push(child);
    return child;
  });
  const voltaire = sessions.start('voltaire', { ...DEFAULTS, startMode: 'all', durationMinutes: 180 });
  const seven = sessions.start('seven', { ...DEFAULTS, startMode: 'all', durationMinutes: 1 });
  assert.equal(voltaire.deadlineAt, '2026-12-14T19:00:00.000Z');
  assert.equal(seven.deadlineAt, '2026-12-14T16:01:00.000Z');
  assert.notEqual(children[0].cwd, children[1].cwd);
  assert.throws(() => sessions.start('seven', DEFAULTS), /7Speaking|déjà/);
  const yquest = sessions.start('yquest', { ...DEFAULTS, startMode: 'all', durationMinutes: 2 });
  assert.equal(children[2].messages[0].settings.startMode, 'all');
  assert.throws(() => sessions.start('yquest', DEFAULTS), /déjà/);
  sessions.command('pause', { sessionId: voltaire.id });
  assert.equal(children[0].messages.at(-1).type, 'pause');
  assert.equal(children[1].messages.at(-1).type, 'start');
  children[0].emit('message', { type: 'status', status: 'paused' });
  children[1].emit('message', { type: 'progress', exercisesCompleted: 7 });
  t.mock.timers.tick(60000);
  assert.equal(children[1].messages.at(-1).type, 'stop');
  assert.equal(sessions.snapshot(voltaire.id).status, 'paused');
  children[1].emit('message', { type: 'done', report: { status: 'cancelled', error: 'Aborted' } });
  children[1].emit('exit', 0);
  assert.equal(sessions.read(seven.id).report.stopReason, 'duration');
  assert.equal(sessions.read(seven.id).status, 'success');
  assert.equal(sessions.read(seven.id).exercisesCompleted, 7);
  assert.equal(children[2].messages.at(-1).type, 'start');
  sessions.command('stop', { sessionId: yquest.id });
  assert.equal(children[2].messages.at(-1).type, 'stop');
  children[2].emit('message', { type: 'done', report: { status: 'cancelled' } });
  children[2].emit('exit', 0);
  assert.equal(sessions.read(yquest.id).status, 'cancelled');
  assert.equal(sessions.busy, true);
  sessions.command('resume', { sessionId: voltaire.id });
  children[0].emit('message', { type: 'status', status: 'running' });
  t.mock.timers.tick(179 * 60000 - 1);
  assert.equal(children[0].messages.at(-1).type, 'resume');
  t.mock.timers.tick(1);
  assert.equal(children[0].messages.at(-1).type, 'stop');
  children[0].emit('message', { type: 'done', report: { status: 'cancelled' } });
  children[0].emit('exit', 0);
  assert.equal(sessions.read(voltaire.id).status, 'success');
  assert.equal(sessions.read(voltaire.id).report.stopReason, 'duration');
  assert.throws(() => sessions.command('stop', { sessionId: voltaire.id }), /Aucune session active/);
  assert.equal(sessions.busy, false);
});

test('settings preserve a three-hour duration and reject invalid durations', () => {
  assert.equal(validateSettings({ startMode: 'all', durationMinutes: 180 }).durationMinutes, 180);
  for (const durationMinutes of [-1, 0.5, '180', 1441]) {
    assert.throws(() => validateSettings({ durationMinutes }), /durée/);
  }
});

test('concurrent checkpoints resume together and a new pause blocks both again', async () => {
  const events = [];
  const control = new RunControl(value => events.push(value));
  let passed = 0;
  control.pause();
  const first = control.checkpoint().then(() => passed++);
  const second = control.checkpoint().then(() => passed++);
  control.resume();
  control.pause();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(passed, 0);
  assert.deepEqual(events, ['pausing', 'paused', 'running', 'pausing', 'paused']);
  control.resume();
  await Promise.all([first, second]);
  assert.equal(passed, 2);
});

test('a session checkpoint survives interruption with counters and logs intact', t => {
  const { directory } = fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const worker = new EventEmitter();
  worker.postMessage = () => {};
  const sessions = new Sessions(directory, () => worker);
  const started = sessions.start('seven', DEFAULTS);
  worker.emit('message', { type: 'progress', exercisesCompleted: 8, message: 'Réponse confirmée' });
  worker.emit('message', { type: 'courses', id: 17, courses: [{ title: 'Carte temporaire' }] });
  t.mock.timers.tick(500);
  const interrupted = new Sessions(directory, () => {}).read(started.id);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.exercisesCompleted, 8);
  assert.equal(interrupted.logs[0].message, 'Réponse confirmée');
  assert.equal(interrupted.courses, null);
  worker.emit('exit', 0);
});

test('a concurrent engine error is not classified as a requested cancellation', () => {
  const control = new RunControl();
  control.stop();
  assert.equal(isCancellation(control.signal, control.signal.reason), true);
  assert.equal(isCancellation(control.signal, new Error('Browser disconnected')), false);
});

test('a failed checkpoint and failed recovery write preserve the last disk report', t => {
  const { directory } = fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const worker = new EventEmitter();
  worker.postMessage = () => {};
  const sessions = new Sessions(directory, () => worker);
  const started = sessions.start('seven', DEFAULTS);
  worker.emit('message', { type: 'progress', exercisesCompleted: 8 });
  t.mock.timers.tick(500);
  fs.mkdirSync(sessions.file(started.id) + '.tmp');
  worker.emit('message', { type: 'progress', exercisesCompleted: 9 });
  t.mock.timers.tick(500);
  assert.match(sessions.snapshot(started.id).persistenceError, /rapport local/);
  assert.equal(sessions.read(started.id).exercisesCompleted, 8);
  const recovered = new Sessions(directory, () => {}).read(started.id);
  assert.equal(recovered.status, 'interrupted');
  assert.equal(recovered.exercisesCompleted, 8);
  assert.match(recovered.persistenceError, /rapport local/);
  worker.emit('exit', 1);
});

test('a crash around the deadline remains an error and does not erase the last confirmed activity', t => {
  const { directory } = fixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const worker = new EventEmitter();
  worker.postMessage = () => {};
  const sessions = new Sessions(directory, () => worker);
  const first = sessions.start('seven', { ...DEFAULTS, durationMinutes: 1 });
  worker.emit('message', { type: 'progress', exercisesCompleted: 5 });
  t.mock.timers.tick(60000);
  worker.emit('message', { type: 'done', report: { status: 'error', error: 'Le navigateur a quitté.' } });
  worker.emit('exit', 1);
  assert.equal(sessions.read(first.id).status, 'error');
  assert.equal(sessions.read(first.id).error, 'Le navigateur a quitté.');
  assert.equal(sessions.read(first.id).exercisesCompleted, 5);
  const second = sessions.start('seven', { ...DEFAULTS, durationMinutes: 1 });
  t.mock.timers.tick(60000);
  worker.emit('exit', 1);
  assert.equal(sessions.read(second.id).status, 'error');
  assert.equal(sessions.read(second.id).report.stopReason, 'duration');
  assert.match(sessions.read(second.id).error, /rapport final/);
});
