'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {runLearningLoop,runLearningActivities,matchesSite}=require('../app/adapters/learning.cjs');
const {validateSettings,DEFAULTS}=require('../app/settings.cjs');
const fs=require('node:fs');
const vm=require('node:vm');
const {prepareLearningNavigation}=require('../app/adapters/learning-navigation.cjs');
const report=()=>({exercisesCompleted:0,answersConfirmed:0,actions:[]});
const answer=key=>({kind:'answer',key,actions:[{type:'click',text:'Valider'}]});
test('learning providers restrict browser attachment to their exact HTTPS domains',()=>{
  assert.ok(matchesSite('https://user.7speaking.com/home','seven'));
  assert.ok(matchesSite('https://exercices.projet-voltaire.fr/entrainement','voltaire'));
  for(const url of ['https://user.7speaking.com.evil.test','http://user.7speaking.com','https://evil.test/7speaking.com'])assert.equal(matchesSite(url,'seven'),false);
  assert.equal(matchesSite('https://projet-voltaire.fr.evil.test','voltaire'),false);
  assert.equal(matchesSite('https://compte.groupe-voltaire.fr/user/list','voltaire'),true);
  assert.equal(matchesSite('https://compte.groupe-voltaire.fr.evil.test/user/list','voltaire'),false);
  assert.equal(matchesSite('https://user:password@user.7speaking.com/home','seven'),false);
});

test('entry navigation waits for a transition without replaying a click',async()=>{
  let applied=0;const state={kind:'entry',key:'portal',action:{text:'ENTRAÎNEMENT'}};
  await assert.rejects(prepareLearningNavigation({},'voltaire',{}, {},{
    read:async()=>state,apply:async()=>{applied++;},wait:async()=>{},timeoutMs:0
  }));
  assert.equal(applied,1);
});

test('navigation cancellation after choosing prevents starting the selected training',async()=>{
  const controller=new AbortController();let applied=0;
  const choice={title:'Module',text:'COMMENCER'};
  await assert.rejects(prepareLearningNavigation({},'voltaire',{
    signal:controller.signal,choose:async()=>{controller.abort();return choice;}
  },{}, {read:async()=>({kind:'catalog',key:'catalog',choices:[choice]}),apply:async()=>{applied++;}}),e=>e.name==='AbortError');
  assert.equal(applied,0);
});

test('7Speaking reconnects once and reopens the selected article after an expired session',async()=>{
  const selected={title:'Article choisi',text:'Article choisi',href:'https://user.7speaking.com/document/21'};
  const updated={...selected,title:'Article rechargé',text:'Article rechargé',index:9};
  const other={title:'Autre article',href:'https://user.7speaking.com/document/22'};
  const catalog=choices=>({kind:'catalog',key:'catalogue',choices});
  const diagnostics={};const applied=[];let stage=0,selectionCount=0,logins=0;
  await prepareLearningNavigation({},'seven',{
    choose:async()=>{selectionCount++;return selected;},
    reauthenticate:async()=>{logins++;stage=2;}
  },diagnostics,{
    read:async()=>[catalog([selected,other]),{kind:'login',key:'login'},catalog([other,updated]),{kind:'activity',key:'article'}][stage],
    apply:async item=>{applied.push(item);stage++;},wait:async()=>{}
  });
  assert.equal(selectionCount,1);
  assert.equal(logins,1);
  assert.deepEqual(applied,[selected,updated]);
  assert.equal(diagnostics.status,'ready');
});

test('7Speaking does not retry the login repeatedly or open another article',async()=>{
  let login=0;
  await assert.rejects(prepareLearningNavigation({},'seven',{reauthenticate:async()=>{login++;}}, {},{
    read:async()=>({kind:'login',key:'login'}),apply:async()=>assert.fail('Clic inattendu.'),wait:async()=>{}
  }),/session du site/);
  assert.equal(login,1);
  const selected={title:'Article choisi',text:'Article choisi',href:'https://user.7speaking.com/document/21'};
  let state={kind:'catalog',key:'catalogue',choices:[selected]};
  await assert.rejects(prepareLearningNavigation({},'seven',{
    choose:async()=>{state={kind:'login',key:'login'};return selected;},
    reauthenticate:async()=>{state={kind:'catalog',key:'catalogue',choices:[{title:'Autre article',href:'https://user.7speaking.com/document/22'}]};}
  },{},{
    read:async()=>state,apply:async()=>assert.fail('Clic inattendu.'),wait:async()=>{},timeoutMs:0
  }),/disparu du catalogue/);
});

test('navigation rejects a changed list before starting a training',async()=>{
  let changed=false,applied=0;const choice={title:'Supérieur',text:'COMMENCER',contextText:'Supérieur COMMENCER'};
  await assert.rejects(prepareLearningNavigation({},'voltaire',{choose:async()=>{changed=true;return choice;}},{},{
    read:async()=>({kind:'catalog',key:'catalog',choices:changed?[{...choice,contextText:'Excellence COMMENCER'}]:[choice]}),apply:async()=>{applied++;}
  }),/liste a changé/);
  assert.equal(applied,0);
});
const orthotypographie={title:'Orthographe — Orthotypographie',name:'Orthotypographie',section:'Orthographe'};
const catalog=(choices,modules=[])=>({kind:'catalog',key:'catalogue',choices,modules});

test('Voltaire waits for the previous module when the catalog fills in stages',async()=>{
  const ready={...orthotypographie,text:'CONTINUER',contextText:'Orthotypographie 50 % Niveau 3 CONTINUER'};
  const other={title:'Excellence',name:'Excellence',text:'COMMENCER'};
  const diagnostics={};const clicked=[];let reads=0;
  await prepareLearningNavigation({},'voltaire',{resumeModule:orthotypographie},diagnostics,{
    read:async()=>{
      if(clicked.length)return {kind:'activity',key:'exercise'};
      reads++;
      if(reads<3)return catalog([other],[{...orthotypographie,status:'loading'}]);
      return catalog([other,{...ready,contextText:ready.contextText+' '+reads}]);
    },
    apply:async item=>clicked.push(item),wait:async()=>{}
  });
  assert.equal(diagnostics.status,'ready');
  assert.deepEqual(diagnostics.module,orthotypographie);
  assert.equal(clicked.length,1);
  assert.equal(clicked[0].contextText,ready.contextText+' 4');
});

test('Voltaire resumes a unique module even when its section heading is absent',async()=>{
  const choice={title:'  ORTHOTYPOGRAPHIE ',name:'Orthotypographie',section:'',text:'CONTINUER'};
  const diagnostics={};let clicked;
  await prepareLearningNavigation({},'voltaire',{resumeModule:orthotypographie},diagnostics,{
    read:async()=>clicked?{kind:'activity',key:'exercise'}:catalog([choice]),
    apply:async item=>{clicked=item;},wait:async()=>{}
  });
  assert.equal(clicked,choice);
  assert.equal(diagnostics.status,'ready');
});

for(const {label,choices,modules,reason} of [
  {label:'completed',choices:[],modules:[{...orthotypographie,status:'completed'}],reason:'module-completed'},
  {label:'assessment',choices:[],modules:[{...orthotypographie,status:'assessment'}],reason:'assessment'},
  {label:'missing',choices:[{title:'Excellence',name:'Excellence'}],modules:[],reason:'module-unavailable'},
  {label:'ambiguous',choices:[orthotypographie,{...orthotypographie}],modules:[],reason:'ambiguous-module'},
  {label:'another section',choices:[{...orthotypographie,title:'Expression — Orthotypographie',section:'Expression'}],modules:[],reason:'module-unavailable'},
  {label:'locked',choices:[],modules:[{...orthotypographie,status:'locked'}],reason:'module-unavailable'}
])test('Voltaire pauses when the previous module is '+label,async()=>{
  const diagnostics={};let clicks=0;
  await prepareLearningNavigation({},'voltaire',{resumeModule:orthotypographie},diagnostics,{
    read:async()=>catalog(choices,modules),apply:async()=>{clicks++;},wait:async()=>{},timeoutMs:0
  });
  assert.equal(clicks,0);
  assert.equal(diagnostics.status,'paused');
  assert.equal(diagnostics.reason,reason);
  assert.match(diagnostics.message,/Orthotypographie/);
});

test('Voltaire reports that no training is available when only assessments remain',async()=>{
  const diagnostics={};let clicks=0;
  await prepareLearningNavigation({},'voltaire',{},diagnostics,{
    read:async()=>({kind:'unavailable',key:'catalogue',reason:'assessment',message:'Une évaluation est requise.'}),
    apply:async()=>{clicks++;},wait:async()=>{},timeoutMs:0
  });
  assert.equal(diagnostics.status,'paused');
  assert.equal(diagnostics.reason,'assessment');
  assert.equal(clicks,0);
});

test('Voltaire does not click if a rate limit arrives before the recovered module hydrates',async()=>{
  const diagnostics={};let reads=0;
  await assert.rejects(prepareLearningNavigation({},'voltaire',{resumeModule:orthotypographie},diagnostics,{
    read:async()=>++reads===1?catalog([]):{kind:'blocked',key:'catalogue',message:'HTTP 429'},
    apply:async()=>assert.fail('Un clic a été effectué'),wait:async()=>{}
  }),/429/);
});

test('learning delay settings reject invalid ranges, types and auto-next flags',()=>{
  for(const bad of [{learningDelayMin:0},{learningDelayMax:60001},{learningDelayMin:2001,learningDelayMax:1000},{learningDelayMin:'1000'},{learningAutoNext:'true'}])assert.throws(()=>validateSettings({...DEFAULTS,...bad}));
  assert.equal(validateSettings({}).learningDelayMin,1000);
});
test('native loop confirms questions sequentially and respects the activity limit',async()=>{
  let n=0;const actions=[],r=report();
  await runLearningLoop({url:()=> 'https://user.7speaking.com/quiz/news/5'},'seven',{maxUnits:2},r,{
    read:async()=>n<2?answer('q'+n):{kind:'done',key:'done'},
    apply:async a=>{actions.push(a.text);n++;},wait:async()=>{}
  });
  assert.equal(r.exercisesCompleted,2);assert.deepEqual(actions,['Valider','Valider']);
});

test('native editing commits the field and the action sends a single browser click', async () => {
  const {applyLearningAction}=require('../app/adapters/learning-page.cjs');
  const calls=[];
  const el={
    isConnected:true, innerText:'', value:'', disabled:false, readOnly:false,
    contains:other=>other===el,
    getClientRects:()=>[{}], closest:()=>null, matches:()=>false,
    blur:()=>calls.push('blur'), scrollIntoView:()=>calls.push('scroll'),
    getBoundingClientRect:()=>({left:0,top:0,right:10,bottom:10})
  };
  const handle={
    evaluate:async(fn,arg)=>fn(el,arg),
    fill:async value=>{calls.push('fill');el.value=value;},
    boundingBox:async()=>({x:0,y:0,width:10,height:10}),
    dispose:async()=>{}
  };
  const page={
    locator:()=>({nth:()=>({waitFor:async()=>{},elementHandle:async()=>handle})}),
    mouse:{move:async()=>{},click:async()=>{calls.push('click');}}
  };
  await applyLearningAction(page,{type:'fill',selector:'input',index:0,text:'',expectedValue:'',value:'ça'});
  el.innerText='Suivant';
  const before = { document: globalThis.document, innerWidth: globalThis.innerWidth, innerHeight: globalThis.innerHeight };
  Object.assign(globalThis, { document: { elementFromPoint: () => el }, innerWidth: 100, innerHeight: 100 });
  try {
    await applyLearningAction(page,{type:'click',selector:'button',index:0,text:'Suivant'});
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
  assert.equal(el.value,'ça');
  assert.deepEqual(calls,['fill','blur','scroll','click']);
});

test('Voltaire aligns Orthotypographie word blocks across layout spaces and keeps ambiguous answers pending', () => {
  const {readLearningPage}=require('../app/adapters/learning-page.cjs');
  const words=['Le','juré','num\u00a07',"n'a",'pas','voulu','prendre','part','à','la','discussion.'];
  class Element {
    constructor(text) {this.innerText=text; this.textContent=text;}
    getClientRects() {return [{}];}
    closest() {return null;}
    contains() {return false;}
    querySelector() {return null;}
    hasAttribute() {return false;}
    matches() {return false;}
  }
  const controls=words.map(text=>new Element(text));
  const buttons=[new Element("Il n'y a pas de faute")];
  const exercise={
    id:17,type:'click_on_mistake',hasMistake:true,
    sentence:[{text:'Le juré',noSpaceAfter:true},{text:'num&nbsp;7',mistake:true},
      {text:"n'a pas voulu prendre part à la discussion."}]
  };
  const exercises=[exercise];
  controls[2].__reactFiber$test={memoizedProps:{exercises}};
  const document={
    body:{innerText:'Cliquez sur la faute\n'+words.join(' ')},
    createElement:()=>({get value(){return this.innerHTML.replaceAll('&nbsp;','\u00a0');}}),
    querySelectorAll:selector=>selector==='div[tabindex="0"]'?controls:buttons
  };
  const read=()=>vm.runInNewContext('('+readLearningPage.toString()+')({provider:"voltaire"})',{
    document, Element, getComputedStyle:()=>({visibility:'visible'}),
    location:{origin:'https://apprentissage.appli3.projet-voltaire.fr',pathname:'/exercice'}
  });
  const result=read();
  assert.equal(result.kind,'answer');
  assert.equal(result.actions[0].index,2);
  assert.equal(result.actions[0].text,'num\u00a07');

  exercises.push({...exercise,id:18,hasMistake:false});
  assert.equal(read().kind,'waiting');
  assert.match(read().message,/Plusieurs exercices/);

  controls[2].__reactFiber$test.memoizedProps.exercise=exercise;
  assert.equal(read().actions[0].index,2);
  controls[2].innerText='num\u00a08';
  assert.equal(read().kind,'waiting');
});

test('7Speaking reacquires the choice if React moves it before the click',async()=>{
  let reads=0,stage=0;
  const r=report(),clicked=[];
  const match={type:'click',text:'Good',index:0};
  const submit={type:'click',text:'Valider',submit:true,index:3};
  await runLearningLoop({},'seven',{maxUnits:1},r,{
    read:async()=>stage===2?{kind:'done',key:'done'}:{
      kind:'answer',key:'quiz',actions:[{...match,index:++reads>=3?1:0},submit]
    },
    apply:async item=>{clicked.push(item);stage++;},
    wait:async()=>{}
  });
  assert.deepEqual(clicked,[{...match,index:1},submit]);
  assert.equal(r.answersConfirmed,1);
});

test('7Speaking bounds recovery and never retries a submission with uncertain delivery', async () => {
  const match = { type: 'click', text: 'Good', index: 0 };
  const submit = { type: 'click', text: 'Valider', submit: true, index: 3 };
  for (const [code, expectedSubmits, message] of [
    ['TARGET_NOT_REACHABLE', 2, /« Valider » reste inaccessible/],
    ['ERR_CONNECTION_CLOSED', 1, /Connexion interrompue/]
  ]) {
    const clicked = [];
    const result = report();
    await assert.rejects(runLearningLoop({}, 'seven', {}, result, {
      read: async () => ({ kind: 'answer', key: 'quiz', actions: [match, submit] }),
      apply: async item => {
        clicked.push(item.text);
        if (item.submit) throw Object.assign(new Error('Connexion interrompue'), { code });
      },
      wait: async () => {}
    }), message);
    assert.deepEqual(clicked, ['Good', ...Array(expectedSubmits).fill('Valider')]);
    assert.equal(result.exercisesCompleted, 0);
  }
});

test('validation follows the relocated button after the field is committed', async () => {
  const fill = {type:'fill',field:0,value:'new answer',index:0};
  const submit = {type:'click',submit:true,text:'Valider',index:2};
  let phase=0;
  const applied=[], r=report();
  await runLearningLoop({},'seven',{maxUnits:1},r,{
    read:async()=>phase===2?{kind:'done',key:'done'}:{
      kind:'answer',key:'question',actions:phase===0?[fill,submit]:[{...submit,index:3}]
    },
    apply:async action=>{applied.push(action);phase++;},
    wait:async()=>{}
  });
  assert.deepEqual(applied,[fill,{...submit,index:3}]);
  assert.equal(r.answersConfirmed,1);
});

test('validation stops when an entered value is missing after editing', async () => {
  const fill = {type:'fill',field:0,value:'new answer'};
  const submit = {type:'click',submit:true,text:'Valider'};
  const applied=[], r=report();
  await assert.rejects(runLearningLoop({},'seven',{},r,{
    read:async()=>({kind:'answer',key:'question',actions:[fill,submit]}),
    apply:async action=>{applied.push(action);},
    wait:async()=>{}
  }),/Validation annulée/);
  assert.deepEqual(applied,[fill]);
  assert.equal(r.answersConfirmed,0);
});

test('Voltaire distinguishes corrections that share the same rule and button labels',()=>{
  const {readLearningPage}=require('../app/adapters/learning-page.cjs');
  const next={innerText:'SUIVANT',getClientRects:()=>[{}],closest:()=>null,matches:()=>false,hasAttribute:()=>false};
  const document={
    body:{innerText:''},createElement:()=>({get value(){return this.innerHTML;}}),
    querySelectorAll:selector=>selector.startsWith('button,')?[next]:[]
  };
  const shared=' Le texte détaillé de la règle et le même bouton restent affichés. '.repeat(5);
  const read=phrase=>{
    document.body.innerText=phrase+shared+'SUIVANT';
    return vm.runInNewContext('('+readLearningPage.toString()+')({provider:"voltaire"})',{
      document,getComputedStyle:()=>({visibility:'visible'}),
      location:{origin:'https://apprentissage.appli3.projet-voltaire.fr',pathname:'/exercice'}
    });
  };
  const first=read('Première phrase');
  const second=read('Deuxième phrase');
  assert.equal(first.feedbackNext,true);
  assert.notEqual(first.key,second.key);
});

test('Voltaire recovers an unconfirmed Suivant once and resumes the same module',async()=>{
  const r={...report(),navigation:{selected:'Orthographe — Excellence'}};
  const next={kind:'action',feedbackNext:true,key:'feedback-1',actions:[{type:'click',text:'SUIVANT'}]};
  const clicked=[];let stage=0,recoveries=0;
  await runLearningLoop({},'voltaire',{maxUnits:1},r,{
    read:async()=>stage===0?next:stage===1?answer('q2'):{kind:'done',key:'done'},
    apply:async item=>{clicked.push(item.text);if(stage===1)stage++;},
    reopenLevel:async()=>{recoveries++;stage=1;},
    wait:async()=>{},timeoutMs:0
  });
  assert.equal(r.answersConfirmed,1);
  assert.equal(recoveries,1);
  assert.deepEqual(clicked,['SUIVANT','Valider']);
  assert.equal(r.actions.filter(item=>item.type==='transition-recovery').length,1);
});

test('Voltaire never replays Suivant when recovery shows the same correction',async()=>{
  const r={...report(),navigation:{selected:'Orthographe — Excellence'}};
  const next={kind:'action',feedbackNext:true,key:'feedback-1',actions:[{type:'click',text:'SUIVANT'}]};
  let clicks=0,recoveries=0;
  await assert.rejects(runLearningLoop({},'voltaire',{},r,{
    read:async()=>next,apply:async()=>{clicks++;},reopenLevel:async()=>{recoveries++;},wait:async()=>{},timeoutMs:0
  }),/même correction/);
  assert.deepEqual([clicks,recoveries,r.answersConfirmed],[1,1,0]);
});

test('Voltaire does not reopen a different module when a correction stalls without a selected module',async()=>{
  const next={kind:'action',feedbackNext:true,key:'feedback-1',actions:[{type:'click',text:'SUIVANT'}]};
  await assert.rejects(runLearningLoop({},'voltaire',{},report(),{
    read:async()=>next,apply:async()=>{},reopenLevel:async()=>assert.fail('Un autre module a été ouvert'),
    wait:async()=>{},timeoutMs:0
  }),/Transition non confirmée/);
});

test('Voltaire finishes cleanly if the module is already complete when recovering Suivant',async()=>{
  const r={...report(),navigation:{selected:'Orthographe — Excellence'}};
  const next={kind:'action',feedbackNext:true,key:'feedback-1',actions:[{type:'click',text:'SUIVANT'}]};
  let clicks=0;
  await runLearningLoop({},'voltaire',{},r,{
    read:async()=>next,apply:async()=>{clicks++;},wait:async()=>{},timeoutMs:0,
    reopenLevel:async()=>{r.levelNavigation={status:'paused',reason:'module-completed',message:'Excellence est terminé.'};}
  });
  assert.equal(r.siteCompleted,true);
  assert.equal(r.stopReason,'module-completed');
  assert.equal(clicks,1);
});

test('a later Voltaire question may repeat after confirmed correction and next phases',async()=>{
  const states=[answer('same-question'),{kind:'action',key:'same-next',actions:[{type:'click',text:'Suivant'}]},
    answer('other-question'),{kind:'action',key:'same-next',actions:[{type:'click',text:'Suivant'}]},answer('same-question'),{kind:'done',key:'done'}];
  let stage=0;const clicked=[],r=report();
  await runLearningLoop({},'voltaire',{maxUnits:3},r,{
    read:async()=>states[stage],wait:async()=>{},apply:async()=>{clicked.push(stage++);}
  });
  assert.equal(r.exercisesCompleted,3);assert.deepEqual(clicked,[0,1,2,3,4]);
});

test('Voltaire counts each completed level once and continues through its menu within the answer limit',async()=>{
  const summary={kind:'action',key:'level-completed',levelCompleted:true,actions:[{type:'click',text:'RETOUR AU MENU'}]};
  const states=[answer('last-question'),summary,{kind:'action',key:'level-2',actions:[{type:'click',text:'CONTINUER'}]},answer('next-level-question'),summary];
  let position=0;const clicked=[],r=report();
  await runLearningLoop({},'voltaire',{maxUnits:2},r,{
    read:async()=>states[position],wait:async()=>{},apply:async()=>{clicked.push(position++);}
  });
  assert.equal(r.exercisesCompleted,2);assert.equal(r.levelsCompleted,2);
  assert.deepEqual(clicked,[0,1,2,3]);assert.equal(r.siteCompleted,undefined);
});

test('Voltaire recognizes completion with auto-next disabled and leaves the menu button untouched',async()=>{
  let clicks=0;const r=report();
  await runLearningLoop({},'voltaire',{settings:{learningAutoNext:false}},r,{
    read:async()=>({kind:'action',key:'complete',levelCompleted:true,actions:[{type:'click',text:'RETOUR AU MENU'}]}),
    wait:async()=>{},apply:async()=>{clicks++;}
  });
  assert.equal(clicks,0);assert.equal(r.levelsCompleted,1);assert.equal(r.exercisesCompleted,0);assert.equal(r.stoppedAtTransition,true);
});

test('a transient empty page never confirms a navigation or causes a second click',async()=>{
  let clicked=0;
  await assert.rejects(runLearningLoop({},'voltaire',{},report(),{
    read:async()=>clicked?{kind:'waiting',key:'loading'}:{kind:'action',key:'next',actions:[{type:'click',text:'Suivant'}]},
    wait:async()=>{},apply:async()=>{clicked++;},timeoutMs:0
  }),/Transition non confirmée/);
  assert.equal(clicked,1);
});

test('navigation patiently reads through loading and clicks only once before the next question',async()=>{
  let stage=0,loads=0;const clicked=[];const r=report();
  await runLearningLoop({},'voltaire',{},r,{
    read:async()=>stage===0?{kind:'action',key:'next',actions:[{type:'click',text:'Suivant'}]}:
      stage===1?(++loads<4?{kind:'waiting',key:'loading'}:answer('new-question')):{kind:'done',key:'done'},
    wait:async()=>{},apply:async()=>{clicked.push(stage++);}
  });
  assert.ok(loads>=4);assert.deepEqual(clicked,[0,1]);assert.equal(r.exercisesCompleted,1);
});
test('unconfirmed answers stop instead of being clicked repeatedly or counted as correct',async()=>{
  let calls=0;const r=report();
  await assert.rejects(runLearningLoop({url:()=>''},'voltaire',{},r,{
    read:async()=>answer('same'),apply:async()=>{calls++;},wait:async()=>{},timeoutMs:0
  }),/pas renvoyée/);
  assert.equal(calls,1);assert.equal(r.exercisesCompleted,0);
});
test('a changed question during the configured delay discards the stale plan',async()=>{
  let phase=0;const seen=[],r=report();
  await runLearningLoop({url:()=>''},'voltaire',{},r,{
    read:async()=>phase===2?{kind:'done',key:'done'}:answer('q'+phase),
    wait:async ms=>{if(ms>=1000&&phase===0)phase=1;},
    apply:async()=>{seen.push(phase);phase=2;}
  });
  assert.deepEqual(seen,[1]);assert.equal(r.exercisesCompleted,1);
});
test('quiz data is read once per activity, then reused without another API call',async()=>{
  const r=report();let reads=0,done=false;
  await runLearningLoop({url:()=> 'https://user.7speaking.com/quiz/news/12'},'seven',{},r,{
    read:async quiz=>done?{kind:'done',key:'done'}:quiz?answer('q'):{kind:'quiz-data',key:'data',quizId:'12'},
    fetchQuiz:async()=>{reads++;return {questions:{data:[]}};},apply:async()=>{done=true;},wait:async()=>{}
  });
  assert.equal(reads,1);assert.equal(r.exercisesCompleted,1);
});
test('cancelled and rate-limited sessions stop before any action',async()=>{
  let applied=0;
  await assert.rejects(runLearningLoop({},'voltaire',{checkpoint:async()=>{throw new Error('cancelled');}},report(),{read:async()=>answer('q'),apply:async()=>{applied++;}}),/cancelled/);
  await assert.rejects(runLearningLoop({},'voltaire',{},report(),{read:async()=>({kind:'blocked',message:'HTTP 429'}),apply:async()=>{applied++;}}),/429/);
  assert.equal(applied,0);
});
test('auto-next can stop at a transition without clicking it',async()=>{
  const r=report();let clicks=0;
  await runLearningLoop({},'seven',{settings:{learningAutoNext:false}},r,{read:async()=>({kind:'action',key:'next',actions:[{type:'click'}]}),apply:async()=>{clicks++;}});
  assert.equal(clicks,0);assert.equal(r.stoppedAtTransition,true);
});
function loadConnector(pages, newBrowserCDPSession) {
  const calls=[];
  const browser={contexts:()=>[{pages:()=>pages}],newBrowserCDPSession,close:async()=>{calls.push('disconnect');}};
  const context=vm.createContext({module:{exports:{}},process:{env:{CDP_URL:'http://127.0.0.1:9222'}},URL,Date,Set,Map,console,
    require:name=>name==='playwright'?{chromium:{connectOverCDP:async(url,options)=>{calls.push({url,options});return browser;}}}:
      name==='../../startup'?{ensureCometRunning:async(_report,options)=>{calls.push({startup:options});}}:require(require.resolve(name,{paths:[require('node:path').resolve(__dirname,'../app/adapters')]}))});
  vm.runInContext(fs.readFileSync(require.resolve('../app/adapters/learning.cjs'),'utf8'),context);
  vm.runInContext('runLearningLoop=async(page,provider,options,report)=>{await options.checkpoint();report.exercisesCompleted=1;report.receivedDelay=options.settings.learningDelayMin;}',context);
  return {run:context.module.exports.run,calls,context};
}
test('connector reuses the selected Comet tab with noDefaults, forwards settings and only disconnects',async()=>{
  const page={url:()=> 'https://user.7speaking.com/quiz/news/12',isClosed:()=>false,on:()=>{},off:()=>{}};
  const {run,calls}=loadConnector([page]);
  const report=await run('seven',{settings:{learningDelayMin:500}});
  assert.equal(report.status,'success');assert.equal(report.receivedDelay,500);
  assert.equal(calls[1].options.noDefaults,true);assert.equal(calls.at(-1),'disconnect');
  assert.equal(calls[0].startup.startUrl,'https://user.7speaking.com/home');
});
test('multiple matching tabs are selected through Studio instead of using an unrelated or arbitrary tab',async()=>{
  const page=id=>({url:()=> 'https://exercices.projet-voltaire.fr/entrainement/'+id,isClosed:()=>false,title:async()=> 'Entraînement '+id,on:()=>{},off:()=>{}});
  const {run,calls}=loadConnector([page(1),page(2)]);let choices;
  const report=await run('voltaire',{settings:{learningDelayMin:1000},choose:async items=>{choices=items;return items[1];}});
  assert.equal(report.status,'success');assert.equal(choices[1].title,'Entraînement 2');
  assert.equal(calls[0].startup.startUrl,'https://compte.groupe-voltaire.fr/');
});

test('Studio labels identical 7Speaking tab titles with the catalogue and quiz identifiers',async()=>{
  const page=path=>({url:()=> 'https://user.7speaking.com'+path,isClosed:()=>false,title:async()=> '7Speaking',on:()=>{},off:()=>{}});
  const {run}=loadConnector([page('/home'),page('/home'),page('/quiz/news/12')]);let choices;
  const report=await run('seven',{settings:{learningDelayMin:1000},choose:async items=>{choices=items;return items[2];}});
  assert.equal(report.status,'success');
  assert.match(choices[0].title,/Catalogue.*onglet 1/);
  assert.match(choices[1].title,/Catalogue.*onglet 2/);
  assert.match(choices[2].title,/Quiz 12/);
});

test('Studio manual connection launches the selected provider and rejects an unknown site',async()=>{
  const calls=[];
  const context=vm.createContext({module:{exports:{}},process:{env:{}},Object,
    require:name=>name==='../startup'?{ensureCometRunning:async(report,options)=>{calls.push(options);report.startup={success:true};}}:
      name==='./settings.cjs'?{validateSettings:value=>value}:require(name)});
  vm.runInContext(fs.readFileSync(require.resolve('../app/diagnostics.cjs'),'utf8'),context);
  const {openBrowser}=context.module.exports;
  const settings={cdpUrl:'http://127.0.0.1:9233',executable:'comet.exe',userDataDir:'profile'};
  for(const site of ['voltaire','seven','yquest'])assert.equal((await openBrowser(settings,site)).success,true);
  assert.deepEqual(calls.map(c=>c.startUrl),['https://compte.groupe-voltaire.fr/','https://user.7speaking.com/home','https://ynov.vimtails.fr/home/dashboard']);
  assert.ok(calls.every(c=>c.cdpUrl===settings.cdpUrl&&c.executable===settings.executable&&c.userDataDir===settings.userDataDir));
  await assert.rejects(openBrowser(settings,'invalid'),/Choisissez un site/);assert.equal(calls.length,3);
});

test('the isolated UI bridge forwards the selected site when connecting Comet',async()=>{
  let exposed;const calls=[];
  const context=vm.createContext({require:()=>({
    contextBridge:{exposeInMainWorld:(_name,value)=>{exposed=value;}},
    ipcRenderer:{invoke:async(channel,action,payload)=>{calls.push(JSON.parse(JSON.stringify({channel,action,payload})));return {ok:true,value:{success:true}};}}
  })});
  vm.runInContext(fs.readFileSync(require.resolve('../app/preload.cjs'),'utf8'),context);
  assert.equal((await exposed.openBrowser('voltaire')).success,true);
  assert.deepEqual(calls,[{channel:'comet:invoke',action:'openBrowser',payload:{adapterId:'voltaire'}}]);
});

test('catalog mode visits remaining activities on both providers without selecting assessments or repeating completed items', async () => {
  async function simulate(provider) {
    const seven = provider === 'seven';
    const host = seven ? 'https://user.7speaking.com' : 'https://apprentissage.appli3.projet-voltaire.fr';
    const picks = [];
    let opened;
    const first = { title: 'Activité incompatible', text: 'Commencer', ...(seven ? { href: host + '/document/10' } : {}) };
    const second = { title: 'Entraînement disponible', text: 'Continuer', ...(seven ? { href: host + '/document/20' } : {}) };
    const duplicate = { ...first, title: 'Même activité dans un autre rayon', href: host + '/quiz/news/10' };
    const page = { url: () => opened?.href ?? host + '/selection-module' };
    const row = report();
    await runLearningActivities(() => page, provider, {
      checkpoint: async () => {},
      choose: () => assert.fail('Le mode catalogue ne doit pas demander de choix.')
    }, row, {
      openCatalog: async () => { opened = null; },
      navigate: (target, id, options, diagnostics) => prepareLearningNavigation(target, id, options, diagnostics, {
        read: async () => opened ? { kind: 'activity', key: 'exercise' } : catalog(
          picks.length && seven ? [duplicate, second, first] : [first, second],
          [{ title: 'Évaluation', status: 'assessment' }]
        ),
        apply: async item => { opened = item; picks.push(item.title); }
      }),
      runActivity: async (_page, _provider, _options, output) => {
        if (opened.title === first.title) return { status: 'skipped', reason: 'Format inconnu' };
        output.exercisesCompleted++;
        output.siteCompleted = true;
      }
    });
    assert.deepEqual(picks, [first.title, second.title]);
    assert.deepEqual(row.activities.map(activity => [activity.status, activity.exercisesCompleted]), [['skipped', 0], ['completed', 1]]);
    assert.equal(row.stopReason, 'catalog-exhausted');
  }
  await Promise.all(['seven', 'voltaire'].map(simulate));
});

test('catalog mode does not repeat a submission when the next state cannot be confirmed', async () => {
  let clicked = false;
  const row = report();
  await assert.rejects(runLearningLoop({url: () => 'https://user.7speaking.com/quiz/news/10'}, 'seven', {
    skipUnsupported: true
  }, row, {
    read: async () => clicked ? { kind: 'unsupported', key: 'unknown', message: 'État non confirmé' } : answer('first'),
    apply: async () => { clicked = true; },
    wait: async () => {}
  }), /État non confirmé/);
  assert.equal(row.exercisesCompleted, 0);
});

test('7Speaking catalogue continues past a timed-out opening without reopening that card', async () => {
  const page = { url: () => 'https://user.7speaking.com/document/9' };
  const output = { exercisesCompleted: 0 };
  let actions = 0;
  await runLearningActivities(() => page, 'seven', { checkpoint: async () => {} }, output, {
    openCatalog: async () => {},
    navigate: async (_page, _provider, options, diagnostics) => {
      if (++actions === 1) {
        diagnostics.activityId = 'grammar';
        diagnostics.selected = 'Grammaire';
        throw Object.assign(new Error('Ouverture non confirmée'), { code: 'SEVEN_ACTIVITY_OPEN_UNCONFIRMED' });
      }
      assert.equal(options.visitedActivities.has('grammar'), true);
      if (actions === 2) {
        Object.assign(diagnostics, { activityId: 'clipped', selected: 'Document masqué' });
        throw Object.assign(new Error('Aucun clic envoyé'), { code: 'SEVEN_ACTIVITY_TARGET_UNREACHABLE' });
      }
      assert.equal(options.visitedActivities.has('clipped'), true);
      if (actions === 3) Object.assign(diagnostics, { activityId: 'news', selected: 'Actualités' });
    },
    runActivity: async (_page, _provider, _options, output) => {
      output.exercisesCompleted++;
      output.siteCompleted = true;
    }
  });
  assert.deepEqual(output.activities.map(({ title, status }) => [title, status]),
    [['Grammaire', 'skipped'], ['Document masqué', 'skipped'], ['Actualités', 'completed']]);
});

test('a waiting catalogue does not clear a pending click when card labels refresh', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const link = 'https://user.7speaking.com/document/21';
  const original = { title: 'Article', text: 'Article', href: link };
  const changed = { ...original, title: 'Article actualisé', text: 'Article actualisé' };
  let reads = 0;
  const applied = [];
  await assert.rejects(prepareLearningNavigation({}, 'seven', { visitedActivities: new Set() }, {}, {
    read: async () => {
      if (!applied.length) return catalog([original]);
      if (++reads === 1) return { kind: 'waiting', key: 'catalogue' };
      return catalog([changed]);
    },
    apply: async item => { applied.push(item); },
    wait: async () => { t.mock.timers.tick(250); },
    timeoutMs: 1000
  }), /n’a pas été confirmée|n'a pas été confirmée/);
  assert.deepEqual(applied, [original]);
});

test('parallel catalogue connectors each clean up only the tab they created', async () => {
  const tabs = [];
  const created = [];
  const existing = { url: () => 'https://user.7speaking.com/home', isClosed: () => false,
    close: async () => assert.fail('L’onglet personnel ne doit pas être fermé.') };
  tabs.push(existing);
  const fixture = loadConnector(tabs, async () => ({
    send: async (method, { url }) => {
      assert.equal(method, 'Target.createTarget');
      let current = url;
      let closed = false;
      const tab = {
        url: () => current, isClosed: () => closed,
        goto: async destination => { current = destination; },
        on() {}, off() {},
        close: async () => { closed = true; }
      };
      tabs.push(tab);
      created.push(tab);
      return { targetId: url };
    },
    detach: async () => {}
  }));
  vm.runInContext(`
    runLearningActivities=async(getPage,provider,options,report)=>{
      await options.checkpoint();
      report.tab=getPage().url();
      if(provider!=='seven')return;
      const previous=getPage();
      let closed=false;
      const popup={url:()=> 'https://user.7speaking.com/document/37',isClosed:()=>closed,on(){},off(){},close:async()=>{closed=true;}};
      report.popup=popup;
      await options.onPageChange(popup);
      report.previousClosed=previous.isClosed();
      report.popupSelected=getPage()===popup;
    };
  `,fixture.context);
  const options = { settings: { startMode: 'all' } };
  const [seven, voltaire] = await Promise.all([fixture.run('seven', options), fixture.run('voltaire', options)]);
  assert.equal(seven.status, 'success');
  assert.equal(seven.tab, 'https://user.7speaking.com/home');
  assert.equal(voltaire.status, 'success');
  assert.equal(voltaire.tab, 'https://compte.groupe-voltaire.fr/');
  assert.equal(created.length, 2);
  assert.ok(created.every(tab => tab.isClosed()));
  assert.equal(seven.previousClosed,true);
  assert.equal(seven.popupSelected,true);
  assert.equal(seven.popup.isClosed(),true);
});

test('Voltaire records an unconfirmed restart of the previous module without a duplicate click', async () => {
  const diagnostics = {};
  const choice = { ...orthotypographie, text:'CONTINUER', contextText:'Orthotypographie CONTINUER' };
  let clicks = 0;
  await prepareLearningNavigation({}, 'voltaire', { resumeModule:orthotypographie }, diagnostics, {
    read: async () => catalog([choice]),
    apply: async () => { clicks++; },
    wait: () => new Promise(resolve => setTimeout(resolve, 60)),
    timeoutMs: 40
  });
  assert.equal(clicks, 1);
  assert.equal(diagnostics.status, 'paused');
  assert.equal(diagnostics.reason, 'module-open-unconfirmed');
  assert.match(diagnostics.message, /réponses déjà confirmées/);
});

test('Voltaire observes the new page when its catalogue control disappears during navigation', async () => {
  const choice = { ...orthotypographie, text:'CONTINUER', contextText:'Orthotypographie CONTINUER' };
  const diagnostics = {};
  let actions = 0;
  await prepareLearningNavigation({}, 'voltaire', { resumeModule:orthotypographie }, diagnostics, {
    read: async () => actions ? { kind:'activity', key:'exercise' } : catalog([choice]),
    apply: async () => {
      actions++;
      throw new Error('elementHandle.evaluate: Execution context was destroyed, most likely because of a navigation');
    },
    wait: async () => {}
  });
  assert.equal(diagnostics.status, 'ready');
  assert.equal(actions, 1);
});
