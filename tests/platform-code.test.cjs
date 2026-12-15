'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeLanguage, parseFilePlan, solveWorkspace } = require('../app/adapters/code-workspace.cjs');
const { retryDelay, withReadOnlyRetry, watchRateLimits } = require('../app/adapters/platform-network.cjs');
const { classifyCodeResult } = require('../app/adapters/code-result.cjs');

test('workspace languages cover the actual course families without treating them as Go', () => {
  for (const [label, expected] of [['Go · visualisation','Go'], ['Python · FastAPI','Python'], ['JavaScript','JavaScript'],
    ['TypeScript','TypeScript'], ['React / TSX','TSX'], ['JSX','JSX'], ['PostgreSQL','SQL'], ['HTML & CSS','HTML'], ['CSS','CSS']]) {
    assert.equal(normalizeLanguage(label), expected);
  }
  assert.equal(normalizeLanguage('unknown'), null);
});
test('workspace plans reject unknown names, duplicates and malformed files before any mutation', () => {
  const files = [{ name: 'index.html' }, { name: 'style.css' }];
  assert.deepEqual(parseFilePlan('```json\n{"files":[{"name":"style.css","content":"/* été */\\n"}]}\n```', files),
    [{ name:'style.css', content:'/* été */\n' }]);
  assert.deepEqual(parseFilePlan('{"files":[]}', files), []);
  for (const plan of [null, {}, { files:[{name:'../script.js',content:'x'}] }, { files:[{name:'index.html'}] },
    { files:[{name:'style.css',content:'a'},{name:'style.css',content:'b'}] }]) {
    assert.throws(() => parseFilePlan(JSON.stringify(plan), files));
  }
});

test('code results require explicit success and prioritize current failures over an old completed status', () => {
  assert.equal(classifyCodeResult({text:'STATUT\nCOMPLÉTÉ\nTests en cours'}),null);
  assert.equal(classifyCodeResult({text:'Tout semble correct'}),null);
  assert.equal(classifyCodeResult({text:'Exercice réussi : 5 / 5 tests passent.',busy:true}),null);
  assert.equal(classifyCodeResult({text:'Exercice réussi : 5 / 5 tests passent.'}).accepted,true);
  assert.equal(classifyCodeResult({text:'Tous les tests sont réussis'}).accepted,true);
  assert.equal(classifyCodeResult({platformAccepted:true}).accepted,true);
  assert.equal(classifyCodeResult({platformAccepted:true,failedChecks:['Objectif non atteint']}).accepted,false);
  for (const diagnostic of ['SyntaxError: Unexpected token', 'main.py:4: NameError: x is not defined',
    'Erreur SQL : column missing', '1 test échoué', 'ERREUR : SELECT attendu']) {
    const result=classifyCodeResult({text:'STATUT\nCOMPLÉTÉ\nExercice réussi\n'+diagnostic});
    assert.equal(result.accepted,false);assert.ok(result.details.includes(diagnostic));
  }
  assert.equal(classifyCodeResult({text:'Exercice réussi',failedChecks:['Colonne name absente']}).accepted,false);
});

test('empty workspace plans still require positive platform acceptance', async () => {
  const {page,deps}=fixture();deps.request=async()=>'{"files":[]}';deps.validate=async()=>({clicked:true});
  await assert.rejects(solveWorkspace(page,{}, {steps:{}},deps),{code:'YQUEST_VALIDATION_UNCONFIRMED'});
});

test('a cancelled assistant request never writes a workspace or starts validation', async () => {
  const {page,deps,events}=fixture();let cancelled=false;
  deps.request=async()=>{cancelled=true;return'{"files":[{"name":"style.css","content":"p{}"}]}';};
  deps.checkpoint=async()=>{if(cancelled)throw Object.assign(new Error('Arrêt utilisateur'),{code:'USER_CANCELLED'});};
  await assert.rejects(solveWorkspace(page,{}, {steps:{}},deps),{code:'USER_CANCELLED'});
  assert.equal(events.some(event=>event==='backup'||event==='validate'||event.startsWith('write:')),false);
});

test('connection loss is propagated immediately instead of requesting a new file plan', async () => {
  const {page,deps}=fixture();let calls=0;
  deps.request=async()=>{calls++;throw new Error('Target page, context or browser has been closed');};
  await assert.rejects(solveWorkspace(page,{}, {steps:{}},deps),/has been closed/);
  assert.equal(calls,1);
});

test('429 cooldown stops promptly when cancelled and never replays the read', async () => {
  let listener;let calls=0;let time=0;const controller=new AbortController();
  const page={on:(_name,callback)=>{listener=callback;},off:()=>{},isClosed:()=>false};
  await assert.rejects(withReadOnlyRetry(page,async()=>{
    calls++;listener({status:()=>429,url:()=> 'https://vimtails.com/track-api/api/events',headers:()=>({'retry-after':'30'})});
    throw new Error('loading');
  },{signal:controller.signal,now:()=>time,wait:async ms=>{time+=ms;controller.abort();},progress:()=>{}}),{code:'USER_CANCELLED'});
  assert.equal(calls,1);assert.equal(time,500);
});
function fixture() {
  const sources = { 'index.html':'<p>Bonjour</p>', 'style.css':'p { color: black; }' };
  let active = 'index.html';
  const events = [];
  const page = {
    evaluate: async () => ({ label:'HTML & CSS',editorCount:1,files:Object.keys(sources).map(name=>({name,button:name})) }),
    getByRole: (_role, {name}) => ({ filter(){return this;}, first(){return this;}, click:async()=>{ active=name; events.push('tab:'+name); } }),
    locator: () => ({ first(){return this;}, waitFor:async()=>{}, inputValue:async()=>sources[active] })
  };
  const deps = { readInstructions:async()=> 'Change les couleurs, préserve le HTML.',
    request:async()=>JSON.stringify({files:[{name:'style.css',content:'p { color: blue; }'}]}),
    insert:async(_page,content,{previousSource})=> { assert.equal(previousSource,sources[active]);sources[active]=content;events.push('write:'+active);return{contentMatches:true}; },
    validate:async()=>{events.push('validate');return{accepted:true};}, backup:async()=>events.push('backup') };
  return { page, sources, events, deps };
}
test('multi-file solver preserves untouched files, verifies persistence and validates last', async () => {
  const {page,sources,events,deps} = fixture();
  const report={steps:{}};
  await solveWorkspace(page,{},report,deps);
  assert.equal(sources['index.html'],'<p>Bonjour</p>');
  assert.equal(sources['style.css'],'p { color: blue; }');
  assert.ok(events.indexOf('backup') < events.indexOf('write:style.css'));
  assert.equal(events.at(-1),'validate');
  assert.equal(report.steps.codeWorkspace.success,true);
});
test('multi-file solver asks for a correction with the actual rejection, without replaying old code', async () => {
  const {page,sources,deps}=fixture();let calls=0;let validations=0;
  deps.request=async(_assistant,prompt,format)=>{
    assert.equal(format,'files');calls++;
    if(calls===2){assert.match(prompt,/Sélecteur p attendu/);assert.match(prompt,/blue/);}
    return JSON.stringify({files:[{name:'style.css',content:calls===1?'div { color: blue; }':'p { color: blue; }'}]});
  };
  deps.validate=async()=>{if(++validations===1)throw Object.assign(new Error('Refus'),{code:'YQUEST_VALIDATION_FAILED',details:'Sélecteur p attendu'});return{accepted:true};};
  await solveWorkspace(page,{}, {steps:{}},deps);
  assert.equal(calls,2);assert.equal(validations,2);assert.equal(sources['style.css'],'p { color: blue; }');
});
test('invalid workspace plans exhaust bounded retries before editing or validating', async () => {
  const {page,events,deps}=fixture();let calls=0;
  deps.request=async()=>{calls++;return'{"files":[{"name":"unknown.py","content":"x"}]}';};
  await assert.rejects(solveWorkspace(page,{}, {steps:{}},deps),/Fichier inconnu/);
  assert.equal(calls,3);assert.equal(events.some(e=>e.startsWith('write:')||e==='validate'),false);
});
test('429 delay honors seconds and HTTP dates and retries only the read callback', async () => {
  assert.equal(retryDelay('2',0),2000);
  assert.equal(retryDelay('Tue, 20 Oct 2026 10:00:00 GMT',Date.parse('2026-10-20T09:59:30Z')),30000);
  let time=0;let calls=0;let listener;
  const page={on:(_name,callback)=>{listener=callback;},off:()=>{listener=null;},isClosed:()=>false};
  const diagnostics={};
  const result=await withReadOnlyRetry(page,async()=>{
    if(++calls===1){listener({status:()=>429,url:()=> 'https://vimtails.com/track-api/api/access/check',headers:()=>({'retry-after':'2'})});throw new Error('Landing affichée');}
    assert.equal(time,2000);return['Go','Python'];
  },{diagnostics,now:()=>time,wait:async ms=>{time+=ms;},progress:()=>{}});
  assert.deepEqual(result,['Go','Python']);assert.equal(diagnostics.attempts.length,2);assert.equal(listener,null);
});
test('long server cooldowns stop with the real 429 diagnostic and do not retry early', async () => {
  let listener;let calls=0;
  const page={on:(_name,callback)=>{listener=callback;},off:()=>{}};
  await assert.rejects(withReadOnlyRetry(page,async()=>{calls++;listener({status:()=>429,url:()=> 'https://vimtails.com/track-api/api/events',headers:()=>({'retry-after':'900'})});throw new Error('loading');},
    {maxWaitMs:300000,now:()=>0}),{code:'YQUEST_RATE_LIMITED'});
  assert.equal(calls,1);
});

test('429 during an activity stops future actions without replaying a submission or changing the VPN', () => {
  let listener;const diagnostics={};let time=0;
  const watcher=watchRateLimits({on:(_name,callback)=>{listener=callback;},off:()=>{listener=null;}},diagnostics,{now:()=>time});
  watcher.check();
  listener({status:()=>429,url:()=> 'https://vimtails.com/track-api/api/exercises/10/submit',headers:()=>({'retry-after':'3'})});
  assert.throws(()=>watcher.check(),{code:'YQUEST_RATE_LIMITED'});
  time=4000;
  assert.throws(()=>watcher.check(),{code:'YQUEST_RATE_LIMITED'});
  assert.equal(diagnostics.rateLimits[0].retryAt,3000);
  watcher.stop();assert.equal(listener,null);
});
