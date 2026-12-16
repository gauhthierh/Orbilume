'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { connectFixtureBrowser } = require('./tests/browser-fixture.cjs');

test('Voltaire handles the passed-level modal above an old dictation and continues at the next training level',async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<p>Écrivez le ou les mots manquants.</p><input disabled><button disabled>VALIDER LA RÉPONSE</button><button id="old-next">Suivant</button><div role="dialog"><h2>Bravo !</h2><p>Vous avez réussi ce niveau.</p><div>RÈGLES ACQUISES</div><button id="back">RETOUR AU MENU</button></div>`);
    await page.evaluate(()=>{
      window.steps=[];window.wrong=0;
      document.querySelector('#old-next').onclick=()=>wrong++;
      document.querySelector('#back').onclick=()=>{
        steps.push('menu');history.pushState({},'', '/niveaux');
        document.body.innerHTML='<section><div>Niveau 2</div><div>9 %</div><div><button id="resume">CONTINUER</button></div></section><ul><li><button onclick="wrong++">Niveau 1 terminé</button></li><li><button onclick="wrong++">Test blanc</button></li></ul>';
        document.querySelector('#resume').onclick=()=>{
          steps.push('level-2');history.pushState({},'', '/exercice');
          document.body.innerHTML='<div tabindex="0" id="word">mot</div>';
          const word=document.querySelector('#word');word.__reactFiber$fixture={memoizedProps:{exercise:{id:42,type:'click_on_word',sentence:[{text:'mot',clue:true}]}},return:null};
          word.onclick=()=>{steps.push('answer');document.body.innerHTML='<button>Suivant</button>';};
        };
      };
    });
    const state=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.equal(state.kind,'action');assert.equal(state.levelCompleted,true);assert.equal(state.actions[0].text,'RETOUR AU MENU');
    const report={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{}});
    assert.equal(report.levelsCompleted,1);assert.equal(report.exercisesCompleted,1);assert.equal(report.siteCompleted,undefined);
    assert.deepEqual(await page.evaluate(()=>({steps,wrong})),{steps:['menu','level-2','answer'],wrong:0});
  }finally{await page?.close();await browser.close();}
});

test('Voltaire continues from the earned-rule modal above the correction', async () => {
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<button onclick="blockedClicks++">Suivant</button>
      <button onclick="blockedClicks++">Continuer</button>
      <div data-testid="modal" style="position:fixed;inset:0">
        <button data-testid="modal-backdrop" aria-label="Close modal" onclick="blockedClicks++" style="position:absolute;inset:0"></button>
        <div data-testid="modal-wrapper" style="position:relative;width:250px;margin:100px auto;background:white">
          <div>+1</div><div>Règle acquise</div><div>Le mot « numéro » en abrégé</div>
          <button id="rule-continue" disabled onclick="resume(event)">Continuer</button>
        </div>
      </div>
      <script>
        window.blockedClicks=0;window.properClicks=0;
        function resume(event) {
          if (!event.isTrusted) return;
          properClicks++;
          document.body.innerHTML='<div>Entraînement terminé</div>';
        }
      </script>`);
    const args={provider:'voltaire'};
    assert.equal((await page.evaluate(readLearningPage,args)).kind,'waiting');
    await page.locator('#rule-continue').evaluate(button=>button.disabled=false);
    const plan=await page.evaluate(readLearningPage,args);
    assert.match(plan.key,/rule-earned:/);
    const report={exercisesCompleted:0,actions:[]};
    await runLearningLoop(page,'voltaire',{},report,{wait:async()=>{}});
    assert.equal(report.siteCompleted,true);
    assert.deepEqual(await page.evaluate(()=>[properClicks,blockedClicks]),[1,0]);
  } finally {await page?.close();await browser.close();}
});

for(const scenario of ['empty level menu','stalled feedback','expired login'])test('Voltaire resumes the same module in the same tab after '+scenario, async () => {
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  const host='https://apprentissage.appli3.projet-voltaire.fr';
  const portal='https://compte.groupe-voltaire.fr';
  const setup=async target => {
    await target.route(portal+'/**', route=>route.request().url().includes('/tool/pv/') ?
      route.fulfill({contentType:'text/html; charset=utf-8',body:`<script>location.replace('${host}/selection-module')</script>`}) :
      route.fulfill({contentType:'text/html; charset=utf-8',body:'<section><h2>Projet Voltaire</h2><a href="/user/universe/1/tool/pv/ws/apprentissage">Entraînement</a></section>'}));
    await target.route(host+'/**', route=>{
      const pathname=new URL(route.request().url()).pathname;
      const body=pathname==='/redirection'?'<p>Connexion perdue</p>':pathname==='/niveaux'?'<p>☰</p>':pathname==='/selection-module'?`
        <section><h2>Supérieur</h2><button onclick="sessionStorage.setItem('wrongModule','yes')">Continuer</button></section>
        <section><h2>Orthotypographie</h2><button onclick="location.href='/exercice/2'">Continuer</button></section>`
        :pathname==='/exercice/2'?`
          <div tabindex="0">Le</div><div tabindex="0" onclick="document.body.innerText='Entraînement terminé'">mot</div>
          <script>
            for(const word of document.querySelectorAll('[tabindex="0"]'))word.__reactFiber$fixture={memoizedProps:{
              exercise:{id:2,type:'click_on_mistake',hasMistake:true,sentence:[{text:'Le'},{text:'mot',mistake:true}]}
            }};
          </script>`
        :scenario==='empty level menu'?`<p>Vous avez réussi ce niveau.</p><button onclick="location.href='/niveaux'">Retour au menu</button>`
        :`<p>Correction de la phrase précédente.</p><button onclick="sessionStorage.setItem('nextClicks', Number(sessionStorage.getItem('nextClicks') || 0) + 1)">Suivant</button>`;
      return route.fulfill({ contentType:'text/html; charset=utf-8', body });
    });
  };
  try {
    page=await browser.contexts()[0].newPage();
    await setup(page);
    const initialTabs = browser.contexts()[0].pages().slice();
    await page.goto(host+(scenario==='expired login'?'/redirection':'/exercice'));
    const report={exercisesCompleted:0,actions:[],navigation:{selected:'Orthotypographie'}};
    await runLearningLoop(page,'voltaire',{maxUnits:1},report,{
      timeoutMs:800,
      wait:ms=>ms>=1000?undefined:new Promise(r=>setTimeout(r,ms))
    });
    assert.equal(report.levelNavigation.selected,'Orthotypographie');
    assert.equal(report.answersConfirmed,1);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('wrongModule')),null);
    const remaining = browser.contexts()[0].pages();
    const extra = remaining.filter(tab => !initialTabs.includes(tab)).map(tab => tab.url());
    // Comet may attach its own sidecar or first-run page asynchronously.
    assert.deepEqual(extra.filter(url => !url.startsWith('chrome://perplexity-onboarding/') && !url.startsWith('https://www.perplexity.ai/sidecar?')), []);
    assert.ok(initialTabs.every(tab => remaining.includes(tab)));
    assert.equal(new URL(page.url()).pathname,'/exercice/2');
    if(scenario==='empty level menu') assert.equal(report.levelsCompleted,1);
    if(scenario==='stalled feedback'){
      assert.equal(report.actions.filter(action=>action.type==='transition-recovery').length,1);
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('nextClicks')),'1');
    }
  } finally {await page?.close();await browser.close();}
});

test('Voltaire identifies a 100% module card with no button and leaves other modules untouched',async()=>{
  const {readLearningNavigation,prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/selection-module');
    await page.setContent(`<h2>Orthographe</h2>
      <article><div><span>Orthotypographie</span></div><div>100&nbsp;%</div></article>
      <article><div>Excellence</div><div>Niveau 1</div><button onclick="window.clicked=true">Commencer</button></article>
      <h2>Courriel</h2>
      <article><div>Effectuez l’évaluation initiale avant de commencer l’entraînement.</div><button onclick="window.clicked=true">Commencer</button></article>`);
    const resumeModule={title:'Orthographe — Orthotypographie',name:'Orthotypographie',section:'Orthographe'};
    const input={provider:'voltaire',resumeModule};
    const state=await page.evaluate(readLearningNavigation,input);
    assert.deepEqual(state.choices.map(item=>item.name),['Excellence']);
    assert.equal(state.modules.find(item=>item.name==='Orthotypographie')?.status,'completed');
    assert.equal(state.modules.find(item=>item.name==='Courriel')?.status,'assessment');
    const diagnostics={};
    await prepareLearningNavigation(page,'voltaire',{resumeModule},diagnostics);
    assert.equal(diagnostics.reason,'module-completed');
    assert.equal(await page.evaluate(()=>Boolean(window.clicked)),false);
  } finally {await page?.close();await browser.close();}
});

test('Voltaire reports assessment, revision and enrollment states from the module catalogue', async () => {
  const { readLearningNavigation, prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/selection-module');
    await page.setContent(`
      <section><h2>Orthographe</h2>
        <article><div>Supérieur</div><div>99 %</div><div>Validation des niveaux 1 à 4</div><button>Continuer</button></article>
        <article><div>Orthotypographie</div><div>100 %</div><div>Test blanc</div><button>Réviser</button></article>
        <article><div>Excellence</div><div>100 %</div><div>1. Atrée</div><button>Réviser</button></article>
      </section>
      <section><h2>Expression</h2><article><p>Effectuez l’évaluation initiale avant de commencer l’entraînement.</p><button>Commencer</button></article></section>
      <div><div><h2>Expression Orale</h2></div></div><div><p>Ce parcours n’est pas inclus dans votre entraînement.</p></div>
      <section><h2>Courriel</h2><article><p>Effectuez l’évaluation initiale avant de commencer l’entraînement.</p><button>Commencer</button></article></section>
    `);
    await page.locator('button').evaluateAll(buttons => {
      for (const button of buttons) button.onclick = () => window.clicked = true;
    });
    const state = await page.evaluate(readLearningNavigation, 'voltaire');
    assert.equal(state.kind, 'unavailable');
    const diagnostics = {};
    await prepareLearningNavigation(page, 'voltaire', {}, diagnostics, { timeoutMs: 0 });
    assert.equal(diagnostics.reason, 'assessment');
    assert.deepEqual(diagnostics.catalog.map(({ title, status, assessmentType, revisionAvailable }) =>
      [title, status, assessmentType ?? null, revisionAvailable ?? false]), [
      ['Orthographe — Supérieur', 'assessment', 'validation', false],
      ['Orthographe — Orthotypographie', 'assessment', 'mock-test', true],
      ['Orthographe — Excellence', 'completed', null, true],
      ['Expression', 'assessment', 'initial-assessment', false],
      ['Courriel', 'assessment', 'initial-assessment', false],
      ['Expression Orale', 'not-included', null, false]
    ]);
    assert.equal(await page.evaluate(() => Boolean(window.clicked)), false);
    await page.getByRole('button', { name: 'Réviser' }).last().evaluate(button => {
      button.onclick = () => history.pushState({}, '', '/entrainement/excellence');
    });
    const revision = {};
    await prepareLearningNavigation(page, 'voltaire', {
      chooseCourse: true,
      choose: choices => {
        assert.deepEqual(choices.map(({ name, level, action }) => [name, level, action]),
          [
            ['Supérieur', 'Validation', 'Continuer'],
            ['Orthotypographie', 'Test blanc chronométré', 'Démarrer la tentative'],
            ['Excellence', 'Révision', 'Réviser'],
            ['Expression', 'Évaluation initiale chronométrée', 'Démarrer la tentative'],
            ['Courriel', 'Évaluation initiale chronométrée', 'Démarrer la tentative']
          ]);
        return choices.find(choice => choice.name === 'Excellence');
      }
    }, revision);
    assert.equal(revision.selected, 'Orthographe — Excellence');
    assert.equal(new URL(page.url()).pathname, '/entrainement/excellence');
    assert.equal(await page.evaluate(() => Boolean(window.clicked)), false);
    await page.evaluate(() => {
      history.replaceState({}, '', '/selection-module');
      document.querySelector('article button').onclick = () => {
        history.pushState({}, '', '/niveaux');
        document.body.innerHTML = '<article><h2>Validation des niveaux 1 à 4</h2><button>Continuer</button></article>';
        document.querySelector('button').onclick = () => history.pushState({}, '', '/exercice');
      };
    });
    const validation = {};
    await prepareLearningNavigation(page, 'voltaire', {
      chooseCourse: true,
      choose: choices => choices.find(choice => choice.name === 'Supérieur')
    }, validation);
    assert.equal(validation.assessment, 'validation des niveaux 1 à 4');
    assert.equal(new URL(page.url()).pathname, '/exercice');
    await page.evaluate(() => history.replaceState({}, '', '/niveaux'));
    const unselected = await page.evaluate(readLearningNavigation, 'voltaire');
    const changed = await page.evaluate(readLearningNavigation, {
      provider: 'voltaire', selectedValidation: 'validation des niveaux 5 à 8'
    });
    assert.equal(unselected.kind, 'paused');
    assert.equal(changed.kind, 'paused');
    const { readLearningPage } = require('./app/adapters/learning-page.cjs');
    for (const [route, message, reason] of [
      ['/evaluation', 'Souhaitez-vous lancer l’évaluation maintenant ?', 'initial-assessment'],
      ['/entrainement', 'Souhaitez-vous commencer le test blanc maintenant ?', 'mock-test-confirmation']
    ]) {
      await page.evaluate(({route, message}) => {
        history.replaceState({}, '', route);
        document.body.innerHTML = '<div><p></p><button>OUI</button></div>';
        document.querySelector('p').textContent = message;
        document.querySelector('button').onclick = () => window.clicked = true;
      }, { route, message });
      const state = await page.evaluate(readLearningPage, { provider: 'voltaire' });
      assert.equal(state.kind, 'unsupported');
      assert.ok(state.key.endsWith(reason));
      assert.match(state.message, /chronomètre/);
      assert.equal(state.actions, undefined);
      assert.equal(await page.evaluate(() => Boolean(window.clicked)), false);
    }
  } finally {
    await page?.close();
    await browser.close();
  }
});

test('Voltaire awaits the completion return button and never treats an ordinary menu link as success',async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent('<p>Vous avez réussi ce niveau.</p><button>Suivant</button><button disabled>RETOUR AU MENU</button>');
    let state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.kind,'waiting');assert.match(state.key,/level-completion-loading/);
    await page.locator('button').last().evaluate(el=>el.disabled=false);
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.levelCompleted,true);
    await page.setContent('<button>RETOUR AU MENU</button>');
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.notEqual(state.levelCompleted,true);
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/niveaux');
    await page.setContent('<section><p>Validation finale</p><div><button>COMMENCER</button></div></section>');
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.kind,'unsupported');
  }finally{await page?.close();await browser.close();}
});

test('Voltaire recognizes a multiword mistake with detached punctuation after Suivant, without replaying the transition',async()=>{
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent('<button id="next">Suivant</button>');
    await page.evaluate(()=>{
      window.transitions=0;window.answers=[];
      document.querySelector('#next').onclick=()=>{
        window.transitions++;
        document.body.innerHTML='<div id="sentence"></div><div tabindex="0"><button>IL N\'Y A PAS DE FAUTE</button></div><button>RÉVÉLER UN INDICE</button>';
        const ex={id:32250,type:'click_on_mistake',hasMistake:true,sentence:[{text:'Cette jeune chercheuse est promise au plus brillant'},{text:'à venir',after:'.',mistake:true,clue:true}]};
        for(const word of ['Cette','jeune','chercheuse','est','promise','au','plus','brillant','à','venir','.']){
          const el=document.createElement('div');el.tabIndex=0;el.textContent=word;
          el.__reactFiber$fixture={memoizedProps:{exercise:ex},return:null};
          el.onclick=()=>{answers.push(word);document.body.innerHTML='<button>Suivant</button>';};
          document.querySelector('#sentence').append(el);
        }
      };
    });
    const report={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{}});
    assert.equal(report.exercisesCompleted,1);assert.deepEqual(await page.evaluate(()=>({transitions,answers})),{transitions:1,answers:['à']});
    assert.equal((await page.evaluate(readLearningPage,{provider:'voltaire'})).kind,'action');
  }finally{await page?.close();await browser.close();}
});

test('Voltaire respects before/after punctuation, contractions and the exact occurrence of repeated word groups',async()=>{
  const {readLearningPage,applyLearningAction}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    async function fixture(sentence,words){
      await page.setContent('<div id="sentence"></div>');
      await page.evaluate(({sentence,words})=>{
        window.clicks=[];
        words.forEach((word,index)=>{const el=document.createElement('div');el.tabIndex=0;el.textContent=word;el.onclick=()=>clicks.push(index);el.__reactFiber$fixture={memoizedProps:{exercise:{id:5,type:'click_on_mistake',hasMistake:true,sentence}},return:null};document.querySelector('#sentence').append(el);});
      },{sentence,words});
    }
    await fixture([{text:'À l',noSpaceAfter:true},{before:"'",text:'à venir',after:',',mistake:true},{text:'nous serons plus prudents.'}],['À','l',"'",'à','venir',',','nous','serons','plus','prudents','.']);
    let state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.kind,'answer');assert.equal(state.actions[0].index,3);
    await applyLearningAction(page,state.actions[0]);assert.deepEqual(await page.evaluate(()=>clicks),[3]);
    await fixture([{text:'Il dit'},{before:'(',text:'à venir',after:')',mistake:true},{text:'demain.'}],['Il','dit','(','à','venir',')','demain','.']);
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.actions[0].index,3);
    await fixture([{text:'à venir puis'},{text:'à venir',after:'.',mistake:true}],['à','venir','puis','à','venir','.']);
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.actions[0].index,3);
    // A missing/different punctuation character is a content mismatch, not spacing.
    await fixture([{text:'Il dit'},{text:'à venir',after:'!',mistake:true}],['Il','dit','à','venir','.']);
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.kind,'waiting');assert.deepEqual(await page.evaluate(()=>clicks),[]);
  }finally{await page?.close();await browser.close();}
});

test('Voltaire recognizes hyphenated numbers split across native words and keeps the exact marked segment',async()=>{
  const {readLearningPage,applyLearningAction}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    const sentence=[{text:'Pour le moment, elle a écrit quatre',noSpaceAfter:true},
      {before:'-',text:'vingts',after:'-',noSpaceAfter:true,mistake:true},{text:'dix-huit pages.'}];
    const words=['Pour','le','moment',',','elle','a','écrit','quatre','-','vingts','-','dix','-','huit','pages','.'];
    async function fixture(rendered){
      await page.setContent('<div id="sentence"></div>');
      await page.evaluate(({sentence,words})=>{
        window.clicks=[];
        words.forEach((word,index)=>{const el=document.createElement('div');el.tabIndex=0;el.textContent=word;
          el.__reactFiber$fixture={memoizedProps:{exercise:{id:98,type:'click_on_mistake',hasMistake:true,sentence}},return:null};
          el.onclick=()=>clicks.push(index);document.querySelector('#sentence').append(el);});
      },{sentence,words:rendered});
    }
    await fixture(words);
    let state=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.equal(state.kind,'answer');assert.equal(state.actions[0].text,'vingts');assert.equal(state.actions[0].index,9);
    await applyLearningAction(page,state.actions[0]);assert.deepEqual(await page.evaluate(()=>clicks),[9]);
    // Spacing may differ, but a missing hyphen or different letters must fail.
    for(const rendered of [words.filter((_,i)=>i!==8),words.map((word,i)=>i===8?'–':word),words.map(word=>word==='vingts'?'vingt':word)]){
      await fixture(rendered);state=await page.evaluate(readLearningPage,{provider:'voltaire'});
      assert.equal(state.kind,'waiting');assert.deepEqual(await page.evaluate(()=>clicks),[]);
    }
  }finally{await page?.close();await browser.close();}
});

test('Voltaire continues after Suivant to the real nonbreaking-hyphen sentence without selecting its punctuation',async()=>{
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent('<button id="next">Suivant</button>');
    await page.evaluate(()=>{
      window.transitions=0;window.answers=[];
      document.querySelector('#next').onclick=event=>{
        if (!event.isTrusted) return;
        transitions++;document.body.innerHTML='<div id="sentence"></div><button>IL N\'Y A PAS DE FAUTE</button><button>RÉVÉLER UN INDICE</button>';
        const ex={id:34061,type:'click_on_mistake',hasMistake:true,sentence:[{noSpaceAfter:true,text:'Ce matelas mesure quatre'},
          {before:'‑',clue:true,mistake:true,text:'vingts‑dix'},{text:'centimètres de large.'}]};
        for(const word of ['Ce',' ','matelas',' ','mesure',' ','quatre','‑','vingts‑dix','centimètres',' ','de',' ','large.']){
          const el=document.createElement('div');el.tabIndex=0;el.textContent=word;
          el.__reactFiber$fixture={memoizedProps:{exercise:ex},return:null};
          el.onclick=()=>{answers.push(word);document.body.innerHTML='<button>Suivant</button>';};
          document.querySelector('#sentence').append(el);
        }
      };
    });
    const report={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{}});
    assert.equal(report.exercisesCompleted,1);
    assert.deepEqual(await page.evaluate(()=>({transitions,answers})),{transitions:1,answers:['vingts‑dix']});
  }finally{await page?.close();await browser.close();}
});

test('Voltaire reacquires the product link after controls move and its portal ticket is renewed',async()=>{
  const {readLearningNavigation,prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();let visited;
    await page.route('https://compte.groupe-voltaire.fr/**',async route=>{
      const u=new URL(route.request().url());visited=u;
      await route.fulfill({contentType:'text/html; charset=utf-8',body:u.pathname.includes('/tool/pv/')?`<script>location.replace('https://apprentissage.appli3.projet-voltaire.fr/exercice')</script>`:
        '<section><h2>Projet Voltaire</h2><a id="training" href="/user/universe/1/tool/pv/ws/apprentissage?ticket=old">ENTRAÎNEMENT</a></section>'});
    });
    await page.goto('https://compte.groupe-voltaire.fr/user/universe/1/list');let moved=false;
    assert.equal((await page.evaluate(readLearningNavigation,'voltaire')).kind,'entry');
    await prepareLearningNavigation(page,'voltaire',{}, {},{read:async()=>{
      const state=await page.evaluate(readLearningNavigation,'voltaire');
      if(state.kind==='entry'&&!moved){moved=true;await page.evaluate(()=>{const control=document.createElement('button');control.textContent='Menu';document.body.prepend(control);document.querySelector('#training').href='/user/universe/1/tool/pv/ws/apprentissage?ticket=renewed';});}
      return state;
    }});
    assert.equal(visited.searchParams.get('ticket'),'renewed');assert.equal(page.url(),'https://apprentissage.appli3.projet-voltaire.fr/exercice');
  }finally{await page?.close();await browser.close();}
});

test('7Speaking loads the quiz requested after opening its tab instead of waiting on the question screen',async()=>{
  const {runLearningLoop}=require('./app/adapters/learning.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://user.7speaking.com/document/42');
    await page.setContent('<div class="appBarTabs__testTab" role="button">Test de compréhension</div>');
    await page.evaluate(()=>{
      window.opened=0;window.submitted=0;
      document.querySelector('.appBarTabs__testTab').onclick=()=>{
        window.opened++;
        document.body.innerHTML='<div class="question__form"><h2 class="question__title">Why are errors positive?</h2><div class="answer-container"><button value="0">Grammar</button><button value="1">Progress</button></div><button id="validate" disabled>Valider</button></div>';
        for(const button of document.querySelectorAll('.answer-container button'))button.onclick=()=>{window.chosen=Number(button.value);document.querySelector('#validate').disabled=false;};
        document.querySelector('#validate').onclick=()=>{window.submitted++;document.body.innerHTML='<div class="result-container">Finished</div>';};
      };
    });
    let reads=0;const report={exercisesCompleted:0,actions:[]};
    await runLearningLoop(page,'seven',{maxUnits:1},report,{wait:async()=>{},fetchQuiz:async()=>{reads++;return {questions:{data:[{id:1,question:'Why are errors positive?',variant:'choice',answerOptions:{options:[{id:'a'},{id:'b'}],answer:[{id:'b'}]}}]}};}});
    assert.equal(reads,1);assert.deepEqual(await page.evaluate(()=>({opened,submitted,chosen})),{opened:1,submitted:1,chosen:1});assert.equal(report.exercisesCompleted,1);
  }finally{await page?.close();await browser.close();}
});

test('7Speaking dismisses the study introduction, selects multiple answers and submits once', async () => {
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/document/812');
    await page.setContent(`<button id="unrelated">Démarrer</button><button class="appBarTabs__testTab">Test de compréhension</button>
      <section role="dialog"><h2>Votre interface d’étude</h2><p>Le document est à gauche.</p><button>Démarrer</button></section>`);
    await page.evaluate(() => {
      window.events = [];
      document.querySelector('#unrelated').onclick = () => events.push('wrong');
      document.querySelector('section button').onclick = () => {
        events.push('intro');
        document.querySelector('section').remove();
      };
      document.querySelector('.appBarTabs__testTab').onclick = () => {
        if (document.querySelector('section')) { events.push('obscured'); return; }
        events.push('quiz');
        history.pushState({}, '', '/quiz/news/812');
        document.body.innerHTML = '<h2 class="question__title">Choose two</h2><div class="answer-container"><button aria-pressed="false">Alpha</button><button aria-pressed="true">Beta</button><button aria-pressed="false">Gamma</button></div><div class="question__btns__container"><button>Valider</button></div>';
        for (const choice of document.querySelectorAll('.answer-container button')) {
          choice.onclick = () => {
            choice.setAttribute('aria-pressed', String(choice.getAttribute('aria-pressed') !== 'true'));
            events.push(choice.innerText);
          };
        }
        document.querySelector('.question__btns__container button').onclick = () => {
          const selected = [...document.querySelectorAll('[aria-pressed="true"]')].map(button => button.innerText);
          events.push('submit:' + selected.join(','));
          document.body.innerHTML = '<div class="result-container">Résultats</div>';
        };
      };
    });
    const report = { exercisesCompleted: 0, actions: [] };
    const quiz = { questions: { data: [{ id: 8, question: 'Choose two', variant: 'choice', answerOptions: {
      options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'g', label: 'Gamma' }],
      answer: [{ id: 'g' }, { id: 'a' }]
    } }] } };
    await runLearningLoop(page, 'seven', { maxUnits: 1 }, report, { wait: async () => {}, fetchQuiz: async () => quiz });
    assert.equal(report.exercisesCompleted, 1);
    assert.deepEqual(await page.evaluate(() => events), ['intro', 'quiz', 'Alpha', 'Beta', 'Gamma', 'submit:Alpha,Gamma']);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking closes the study tips overlay before using the obscured comprehension tab', async () => {
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/document/813');
    await page.setContent(`<button class="appBarTabs__testTab">Test de compréhension</button>
      <button id="outside">Continuer la lecture</button>
      <div style="position:fixed;inset:0;background:#0005">
        <aside style="margin:5rem;background:white">
          <h2>Quelques précieux conseils</h2>
          <p>Voici 4 conseils, sous forme de diaporama.</p>
          <button aria-label="Fermer"><svg width="12" height="12"></svg></button>
          <button>Suivant</button>
        </aside>
      </div>`);
    await page.evaluate(() => {
      window.events = [];
      document.querySelector('#outside').onclick = () => events.push('wrong');
      document.querySelector('aside button:last-child').onclick = () => events.push('unexpected-next');
      document.querySelector('aside button').onclick = event => {
        events.push('close-tips');
        event.currentTarget.closest('aside').parentElement.remove();
      };
      document.querySelector('.appBarTabs__testTab').onclick = () => {
        events.push('quiz');
        history.pushState({}, '', '/quiz/news/813');
        document.body.innerHTML = '<div class="result-container">Résultats</div>';
      };
    });
    const report = { exercisesCompleted: 0, actions: [] };
    await runLearningLoop(page, 'seven', {}, report, { wait: async () => {}, timeoutMs: 2000 });
    assert.equal(report.siteCompleted, true);
    assert.deepEqual(await page.evaluate(() => events), ['close-tips', 'quiz']);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking handles the handoff from Démarrer to a guide with Close, Skip and Next', async () => {
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/document/816');
    await page.setContent(`<button role="tab">Test de compréhension</button>
      <section role="dialog"><h2>Votre interface d’étude</h2><button data-action="primary" aria-label="Go to next step">Démarrer</button></section>`);
    await page.evaluate(() => {
      window.events = [];
      document.querySelector('section button').onclick = () => {
        events.push('start');
        const panel = document.querySelector('section');
        panel.innerHTML = '<header><h2>Quelques précieux conseils</h2><button data-action="close">×</button></header><footer><button>Ignorer</button><button>Suivant</button></footer>';
        const close = panel.querySelector('[data-action=close]');
        close.disabled = true;
        setTimeout(() => { close.disabled = false; }, 120);
        close.onclick = () => { events.push('close'); panel.remove(); };
        panel.querySelectorAll('footer button').forEach(button => { button.disabled = true; button.onclick = () => events.push('wrong'); });
      };
      document.querySelector('[role=tab]').onclick = () => {
        events.push('quiz');
        document.body.innerHTML = '<div class="result-container">Résultats</div>';
      };
    });
    const report = { exercisesCompleted: 0, actions: [] };
    await runLearningLoop(page, 'seven', {}, report, { wait: async () => {}, timeoutMs: 2000 });
    assert.deepEqual(await page.evaluate(() => events), ['start', 'close', 'quiz']);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking opens the selected catalogue preview and continues into an in-place document', async () => {
  const { prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/home');
    await page.setContent(`<div class="carousel__items"><div class="MuiButtonBase-root" role="button">Le document choisi Audio 15min</div></div>
      <button id="outside">Démarrer</button>`);
    await page.evaluate(() => {
      window.events = [];
      document.querySelector('#outside').onclick = () => events.push('wrong');
      document.querySelector('[role=button]').onclick = () => {
        events.push('card');
        const dialog = document.createElement('section');
        dialog.setAttribute('role', 'dialog');
        dialog.innerHTML = '<h2>Le document choisi</h2><button disabled>Ouvrir le document</button>';
        document.body.append(dialog);
        const open = dialog.querySelector('button');
        setTimeout(() => { open.disabled = false; }, 120);
        open.onclick = () => {
          events.push('preview');
          dialog.remove();
          document.body.insertAdjacentHTML('beforeend', '<button role="tab">Test de compréhension</button>');
          document.querySelector('[role=tab]').onclick = () => {
            events.push('quiz');
            document.body.innerHTML = '<div class="result-container">Résultats</div>';
          };
        };
      };
    });
    const report = { navigation: {}, exercisesCompleted: 0, actions: [] };
    await prepareLearningNavigation(page, 'seven', { choose: choices => choices[0] }, report.navigation);
    assert.equal(report.navigation.status, 'ready');
    await runLearningLoop(page, 'seven', {}, report, { wait: async () => {} });
    assert.deepEqual(await page.evaluate(() => events), ['card', 'preview', 'quiz']);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking follows the document popup from the selected card without opening it twice', async () => {
  const { prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/home');
    await page.setContent('<div class="carousel__items"><div class="MuiButtonBase-root" role="button">Le document choisi Vidéo 15min</div></div>');
    await page.evaluate(() => {
      window.opens = 0;
      document.querySelector('[role=button]').onclick = () => {
        opens++;
        window.open('/document/817', '_blank');
      };
    });
    let selectedPage;
    const diagnostics = {};
    await prepareLearningNavigation(page, 'seven', {
      choose: choices => choices[0], onPageChange: popup => { selectedPage = popup; }
    }, diagnostics);
    assert.equal(diagnostics.status, 'ready');
    assert.equal(selectedPage.url(), 'https://user.7speaking.com/document/817');
    assert.equal(await page.evaluate(() => opens), 1);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking recognizes grammar sheets and professional modules without confusing their IDs with a news quiz', async () => {
  const { prepareLearningNavigation, runLearningLoop } = require('./app/adapters/learning.cjs');
  const { readLearningPage } = require('./app/adapters/learning-page.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  const host = 'https://user.7speaking.com';
  try {
    page = await browser.contexts()[0].newPage();
    await page.route(host + '/**', request => {
      const route = new URL(request.request().url()).pathname;
      let body = '<a href="/workshop/linguistic-content/grammar/sheet/13">Grammaire Capacité</a><a href="/professional-survival-kit/46/1/1">Anglais professionnel</a>';
      if (route.endsWith('/sheet/13')) body = '<main><h1>Fiche de grammaire sur la capacité</h1><p>Can, could et be able to</p></main>';
      if (route.startsWith('/professional-survival-kit')) body = '<button role="tab">Test de compréhension</button>';
      return request.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    const grammar = {};
    await page.goto(host + '/home');
    await prepareLearningNavigation(page, 'seven', { choose: choices => choices.find(choice => choice.level === 'Grammaire') }, grammar);
    assert.equal(grammar.status, 'ready');
    const sheet = await page.evaluate(readLearningPage, { provider: 'seven' });
    assert.equal(sheet.kind, 'unsupported');
    assert.match(sheet.message, /fiche de grammaire/);

    await page.goto(host + '/home');
    const professional = { navigation: {}, exercisesCompleted: 0, actions: [] };
    await prepareLearningNavigation(page, 'seven', { choose: choices => choices.find(choice => choice.level === 'Anglais professionnel') }, professional.navigation);
    assert.equal(professional.navigation.status, 'ready');
    await page.evaluate(() => {
      document.querySelector('[role=tab]').onclick = () => {
        document.body.innerHTML = '<h2 class="question__title">Choose one</h2><div class="answer-container"><button>Alpha</button><button>Beta</button></div><div class="question__btns__container"><button>Valider</button></div>';
        document.querySelector('h2').__reactFiber$fixture = { memoizedProps: { question: {
          id: 8, question: 'Choose one', variant: 'choice',
          answerOptions: { options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }], answer: [{ id: 'a' }] }
        } } };
        document.querySelector('.answer-container button').onclick = () => { window.selected = true; };
        document.querySelector('.question__btns__container button').onclick = () => {
          if (window.selected) document.body.innerHTML = '<div class="result-container">Résultats</div>';
        };
      };
    });
    await runLearningLoop(page, 'seven', { maxUnits: 1 }, professional, {
      wait: async () => {}, fetchQuiz: async () => assert.fail('API actualités interdite pour ce module')
    });
    assert.equal(professional.exercisesCompleted, 1);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking follows the guide when only Next is available and ignores the reading carousel', async () => {
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/document/814');
    await page.setContent(`<button role="tab">Test de compréhension</button><button id="outside">Suivant</button>
      <section role="dialog" style="position:fixed;inset:30px;background:white">
        <h2>Quelques précieux conseils</h2><p>Conseil 1</p><button>Suivant</button>
      </section>`);
    await page.evaluate(() => {
      window.events = [];
      document.querySelector('#outside').onclick = () => events.push('wrong');
      document.querySelector('section button').onclick = () => {
        events.push('next-tip');
        const panel = document.querySelector('section');
        if (events.length === 2) panel.remove();
        else panel.querySelector('p').textContent = 'Conseil 2';
      };
      document.querySelector('[role=tab]').onclick = () => {
        events.push('quiz');
        document.body.innerHTML = '<div class="result-container">Résultats</div>';
      };
    });
    const report = { exercisesCompleted: 0, actions: [] };
    await runLearningLoop(page, 'seven', {}, report, { wait: async () => {} });
    assert.equal(report.siteCompleted, true);
    assert.deepEqual(await page.evaluate(() => events), ['next-tip', 'next-tip', 'quiz']);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking reacquires a replaced quiz tab and waits for a partially covered submit button', async () => {
  const { applyLearningAction } = require('./app/adapters/learning-page.cjs');
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/document/815');
    await page.setContent('<button class="appBarTabs__testTab">Test de compréhension</button>');
    await page.evaluate(() => {
      window.events = [];
      window.openQuiz = () => {
        events.push('quiz');
        history.pushState({}, '', '/quiz/news/815');
        document.body.innerHTML = '<h2 class="question__title">Choose one</h2><div class="answer-container"><button>Alpha</button><button>Beta</button></div><div class="question__btns__container"><button disabled style="width:160px;height:60px">Valider</button></div>';
        const submit = document.querySelector('.question__btns__container button');
        document.querySelector('.answer-container button').onclick = () => {
          events.push('answer');
          setTimeout(() => { submit.disabled = false; }, 250);
        };
        submit.onclick = () => {
          events.push('submit');
          document.body.innerHTML = '<div class="result-container">Résultats</div>';
        };
        const box = submit.getBoundingClientRect();
        const cover = document.createElement('div');
        cover.style.cssText = 'position:fixed;z-index:10;background:#333;width:30px;height:60px;top:' + box.top + 'px;left:' + (box.left + 65) + 'px';
        cover.onclick = () => events.push('wrong-overlay');
        document.body.append(cover);
      };
      document.querySelector('button').onclick = () => events.push('wrong-old-tab');
    });
    let replaced = false;
    const apply = async action => {
      if (!replaced && action.text === 'Test de compréhension') {
        replaced = true;
        await page.evaluate(() => {
          const tab = document.querySelector('.appBarTabs__testTab');
          tab.className = '';
          tab.textContent = 'Autre commande';
          const replacement = document.createElement('button');
          replacement.className = 'appBarTabs__testTab';
          replacement.textContent = 'Test de compréhension';
          replacement.onclick = openQuiz;
          tab.after(replacement);
        });
      }
      return applyLearningAction(page, action);
    };
    const quiz = { questions: { data: [{ id: 1, question: 'Choose one', variant: 'choice',
      answerOptions: { options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }], answer: [{ id: 'a' }] } }] } };
    const report = { exercisesCompleted: 0, actions: [] };
    await runLearningLoop(page, 'seven', { maxUnits: 1 }, report,
      { apply, wait: async () => {}, fetchQuiz: async () => quiz });
    assert.equal(report.exercisesCompleted, 1);
    assert.deepEqual(await page.evaluate(() => events), ['quiz', 'answer', 'submit']);
  } finally { await page?.close(); await browser.close(); }
});

test('Voltaire completes explicitly selected validations and timed assessments on simulated pages', async () => {
  const { prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  try {
    for (const name of ['Supérieur', 'Orthotypographie', 'Expression', 'Courriel']) {
      const page = await browser.contexts()[0].newPage();
      try {
        await page.goto('https://apprentissage.appli3.projet-voltaire.fr/selection-module');
        await page.setContent(`<section><h2>Orthographe</h2><article><div>Orthotypographie</div><div>100 %</div><div>Test blanc</div><button>Réviser</button></article></section>
          <section><h2>Expression</h2><article><p>Effectuez l’évaluation initiale avant de commencer l’entraînement.</p><button>Commencer</button></article></section>
          <section><h2>Courriel</h2><article><p>Effectuez l’évaluation initiale avant de commencer l’entraînement.</p><button>Commencer</button></article></section>
          <section><h2>Orthographe</h2><article><div>Supérieur</div><div>Validation des niveaux 1 à 4</div><button>Continuer</button></article></section>`);
        await page.evaluate(() => {
          window.steps = [];
          function showExercise(result, mock = false, expression = false) {
            document.body.innerHTML = '<div tabindex="0">mot</div>';
            const word = document.querySelector('[tabindex="0"]');
            word.__reactFiber$fixture = { memoizedProps: { exercise: {
              id: 1, type: 'click_on_word', sentence: [{ text: 'mot', clue: true }]
            } } };
            word.onclick = () => {
              steps.push('answer');
              if (mock) {
                history.pushState({}, '', '/niveaux');
                document.body.innerHTML = '<h2>Orthotypographie</h2><p>Dernier score : 100 %</p><button>VOIR LE DÉTAIL DE MES TESTS BLANCS</button>';
              } else if (expression) {
                history.pushState({}, '', '/selection-module');
                document.body.innerHTML = '<h2>Expression</h2><article><p>Vocabulaire Niveau 1</p><button>Commencer</button></article>';
              } else {
                document.body.innerHTML = '<p>' + result + '</p>';
              }
            };
          }
          function showPrompt(mock, expression = false) {
            history.pushState({}, '', mock ? '/entrainement' : '/evaluation');
            document.body.innerHTML = '<section><p>' + (mock ? 'Souhaitez-vous commencer le test blanc maintenant ?' :
              'Souhaitez-vous démarrer l’évaluation maintenant ?') + '</p><button>OUI</button></section>';
            document.querySelector('button').onclick = () => {
              steps.push('confirmation');
              showExercise('L’évaluation est terminée.', mock, expression);
            };
          }
          [...document.querySelectorAll('section')].forEach((section, index) => {
            section.querySelector('button').onclick = () => {
              steps.push(section.querySelector('h2').innerText);
              if (index === 3) {
                history.pushState({}, '', '/niveaux');
                document.body.innerHTML = '<article><h2>Validation des niveaux 1 à 4</h2><button>Continuer</button></article>';
                document.querySelector('button').onclick = () => {
                  steps.push('validation');
                  history.pushState({}, '', '/exercice');
                  showExercise('Bilan de la session');
                };
                return;
              }
              if (index !== 0) { showPrompt(false, index === 1); return; }
              history.pushState({}, '', '/niveaux');
              document.body.innerHTML = '<h2>Test blanc</h2><ul><li><div style="cursor:pointer">Test blanc</div></li></ul>';
              const row = document.querySelector('li div');
              row.__reactProps$fixture = { onClick: () => {} };
              row.onclick = () => { steps.push('test blanc'); showPrompt(true); };
            };
          });
        });
        const report = { navigation: {}, exercisesCompleted: 0, actions: [] };
        await prepareLearningNavigation(page, 'voltaire', {
          chooseCourse: true, choose: choices => choices.find(choice => choice.name === name)
        }, report.navigation);
        await runLearningLoop(page, 'voltaire', { maxUnits: 1 }, report, { wait: async () => {} });
        const expected = name === 'Supérieur' ? ['Orthographe', 'validation'] : name === 'Orthotypographie' ?
          ['Orthographe', 'test blanc', 'confirmation'] : [name, 'confirmation'];
        assert.deepEqual(await page.evaluate(() => steps), [...expected, 'answer']);
        assert.equal(report.exercisesCompleted, 1);
        assert.equal(report.siteCompleted, true);
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});

test('Voltaire audio dictation fills the explicit correction rather than the misspelled sentence',async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<p>Écrivez le ou les mots manquants.</p><p>Écoutez la phrase et écrivez les mots manquants dans le texte.</p><button onclick="window.skipped=true">JE NE PEUX PAS ÉCOUTER</button><div>Elle aime son métier, <input type="text"> se voit.</div><button id="validate" disabled>VALIDER LA RÉPONSE</button>`);
    await page.evaluate(()=>{
      window.events=[];
      const input=document.querySelector('input');
      const blocks=[{text:'Elle aime son métier,'},{text:'sa',mistake:true,clue:true},{text:'se voit.'}];
      const exercise={id:32342,type:'click_on_mistake',hasMistake:true,sentence:blocks,corrections:[[{text:blocks[0].text,correction:false},{text:'ça',correction:true},{text:blocks[2].text,correction:false}]]};
      input.__reactFiber$fixture={memoizedProps:{isDictation:true,index:1,wordBlock:blocks[1],wordBlocks:blocks,alreadyAnswered:false},return:{memoizedProps:{isDictation:true,exercise,wordBlocks:blocks,alreadyAnswered:false},return:null}};
      input.oninput=event=>{
        if (!event.isTrusted) { input.value=''; return; }
        window.events.push(input.value);
        document.querySelector('#validate').disabled=input.value!=='ça';
      };
      document.querySelector('#validate').onclick=event=>{
        if (!event.isTrusted) return;
        window.events.push('validated');
        document.body.innerHTML='<button>Suivant</button>';
      };
    });
    const state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.kind,'answer');assert.equal(state.actions[0].value,'ça');
    const report={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{}});
    assert.equal(report.exercisesCompleted,1);assert.deepEqual(await page.evaluate(()=>events),['ça','validated']);assert.equal(await page.evaluate(()=>!!window.skipped),false);
  }finally{await page?.close();await browser.close();}
});

test('Voltaire dictation maps multiple input types to their exact blocks and rejects missing corrections or changed text',async()=>{
  const {readLearningPage,applyLearningAction}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    const setup=async()=>{
      await page.setContent('<p>Écrivez le ou les mots manquants.</p><input type="text"><span> et </span><textarea></textarea><button id="validate" disabled>VALIDER LA RÉPONSE</button>');
      await page.evaluate(()=>{
        window.events=[];
        const blocks=[{text:'Ils'},{text:'son',mistake:true,clue:true},{text:'et'},{text:'arriver',mistake:true,clue:true}];
        window.exercise={id:12,type:'click_on_mistake',sentence:blocks,corrections:[[{text:'Ils'},{text:'se sont',correction:true},{text:'et'},{text:'arrivés',correction:true}]]};
        const context={isDictation:true,exercise,wordBlocks:blocks};
        [...document.querySelectorAll('input,textarea')].forEach((input,i)=>{
          const index=i===0?1:3;input.__reactFiber$fixture={memoizedProps:{isDictation:true,index,wordBlock:blocks[index],wordBlocks:blocks},return:{memoizedProps:context,return:null}};
          input.oninput=()=>{events.push(input.value);document.querySelector('#validate').disabled=!(document.querySelector('input').value==='se sont'&&document.querySelector('textarea').value==='arrivés');};
        });
        document.querySelector('#validate').onclick=()=>{events.push('validated');document.body.innerHTML='<button>Suivant</button>';};
      });
    };
    await setup();const plan=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.deepEqual(plan.actions.filter(a=>a.type==='fill').map(a=>a.value),['se sont','arrivés']);
    await page.locator('input').fill('changement manuel');
    await assert.rejects(applyLearningAction(page,plan.actions[0]),/Champ modifié/);
    await setup();const report={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{}});
    assert.deepEqual(await page.evaluate(()=>events),['se sont','arrivés','validated']);assert.equal(report.exercisesCompleted,1);
    await setup();await page.evaluate(()=>{exercise.corrections=[];});
    const rejected=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(rejected.kind,'unsupported');assert.equal(await page.locator('input').inputValue(),'');
    await page.evaluate(()=>{const input=document.querySelector('input');input.__reactFiber$fixture.memoizedProps.index=3;});
    assert.equal((await page.evaluate(readLearningPage,{provider:'voltaire'})).kind,'unsupported');
  }finally{await page?.close();await browser.close();}
});

test('Voltaire enters the correct portal product, lists unlocked modules and waits for training before reading',async()=>{
  const {readLearningNavigation,prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const {readAuthState}=require('./app/authentication.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();const requests=[];
    await page.route('https://compte.groupe-voltaire.fr/**',async route=>{
      const path=new URL(route.request().url()).pathname;requests.push(path);
      if(path.includes('/tool/lsf/'))throw Error('Wrong product');
      await route.fulfill({contentType:'text/html; charset=utf-8',body:path.includes('/tool/pv/')?
        `<script>location.replace('https://apprentissage.appli3.projet-voltaire.fr/selection-module')</script>`:
        `<div class="universeCard"><h2>Initiation à la langue des signes</h2><div><a target="_blank" href="/user/universe/1/tool/lsf/ws/apprentissage">ENTRAÎNEMENT</a></div></div><div class="universeCard"><h2>Projet Voltaire</h2><div><a target="_blank" href="/user/universe/1/tool/pv/ws/apprentissage">ENTRAÎNEMENT</a></div></div>`});
    });
    await page.route('https://apprentissage.appli3.projet-voltaire.fr/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:new URL(route.request().url()).pathname==='/niveaux'?
      `<div>Orthographe Supérieur</div><div>Niveau 1</div><button onclick="setTimeout(()=>location.href='/exercice',120)">COMMENCER</button><div>Validation finale</div><div>Test blanc</div>`:
      `<div><div>Orthographe</div><div><article><div>Supérieur</div><div>0 %</div><div>Niveau 1</div><div><div><button role="button" onclick="setTimeout(()=>location.href='/niveaux',120)">COMMENCER</button></div></div></article><article><div>Orthotypographie</div><div>Pour accéder à ce module, veuillez terminer le précédent.</div><button disabled>COMMENCER</button></article></div><div>Expression</div><div>Effectuez l’évaluation initiale avant de commencer l’entraînement.<button>COMMENCER</button></div></div>`}));
    await page.goto('https://compte.groupe-voltaire.fr/user/universe/1/list');
    assert.equal((await page.evaluate(readAuthState,'voltaire')).kind,'authenticated');
    const entry=await page.evaluate(readLearningNavigation,'voltaire');assert.equal(entry.kind,'entry');assert.match(entry.action.href,/\/tool\/pv\//);
    let offered;const diagnostics={};const count=browser.contexts()[0].pages().length;
    await prepareLearningNavigation(page,'voltaire',{choose:async choices=>{offered=choices;return choices[0];}},diagnostics);
    assert.equal(diagnostics.status,'ready');assert.deepEqual(offered.map(c=>c.title),['Orthographe — Supérieur']);
    assert.equal(page.url(),'https://apprentissage.appli3.projet-voltaire.fr/exercice');
    assert.equal(browser.contexts()[0].pages().length,count);assert.equal(requests.some(p=>p.includes('/lsf/')),false);
    assert.deepEqual(diagnostics.transitions,['entry','catalog','entry']);
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/selection-module');
    assert.equal((await page.evaluate(readAuthState,'voltaire')).kind,'authenticated');
  }finally{await page?.close();await browser.close();}
});

test('Voltaire never starts a different module after reordering identical COMMENCER buttons',async()=>{
  const {readLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const {applyLearningAction}=require('./app/adapters/learning-page.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/selection-module');
    await page.setContent('<div>Orthographe</div><section id="cards"><article>Supérieur<button onclick="window.clicked=true">COMMENCER</button></article><article>Excellence<button onclick="window.clicked=true">COMMENCER</button></article></section>');
    const choice=(await page.evaluate(readLearningNavigation,'voltaire')).choices[0];
    await page.evaluate(()=>{const cards=document.querySelector('#cards');cards.prepend(cards.lastElementChild);});
    await assert.rejects(applyLearningAction(page,choice),/module a changé/);assert.equal(await page.evaluate(()=>!!window.clicked),false);
    await page.setContent('<div>Expression</div><article>Effectuez l’évaluation initiale avant de commencer l’entraînement.<button>COMMENCER</button></article>');
    const state=await page.evaluate(readLearningNavigation,'voltaire');assert.equal(state.kind,'unavailable');assert.match(state.message,/évaluation initiale/);
  }finally{await page?.close();await browser.close();}
});

test('Voltaire waits for enrollment data and accepts a module card with a help button',async()=>{
  const {readLearningNavigation,prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/selection-module');
    await page.setContent('<div id="catalog"></div>');
    assert.equal((await page.evaluate(readLearningNavigation,'voltaire')).kind,'waiting');
    await page.evaluate(()=>{
      document.querySelector('#catalog').innerHTML='<div>Orthographe</div><article><div>Supérieur</div><p>Pour accéder à ce module, veuillez terminer le précédent.</p><button disabled>COMMENCER</button></article>';
      setTimeout(()=>{document.querySelector('#catalog').innerHTML=`<div>Orthographe</div><article><div>Supérieur</div><button onclick="window.help=true">Plus d’informations</button><div>Niveau 1</div><div><button onclick="window.started=(window.started||0)+1;history.pushState({},'', '/exercice')">COMMENCER</button></div></article>`;},1100);
    });
    const diagnostics={};await prepareLearningNavigation(page,'voltaire',{choose:async choices=>choices[0]},diagnostics);
    assert.equal(diagnostics.selected,'Orthographe — Supérieur');assert.equal(page.url(),'https://apprentissage.appli3.projet-voltaire.fr/exercice');
    assert.equal(await page.evaluate(()=>started),1);assert.equal(await page.evaluate(()=>!!window.help),false);
  }finally{await page?.close();await browser.close();}
});

test('Voltaire continues when later questions and their correction buttons repeat',async()=>{
  const {runLearningLoop}=require('./app/adapters/learning.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<div id="fixture"></div><script>
      window.answers=0;window.nexts=0;window.position=0;
      function show(){document.body.innerHTML='<div tabindex="0" onclick="answer()">mot</div>';document.querySelector('[tabindex]').__reactFiber$fixture={memoizedProps:{exercise:{id:position===1?'second':'repeated',type:'click_on_word',sentence:[{text:'mot',clue:true}]}},return:null};}
      function answer(){answers++;document.body.innerHTML='<button onclick="next()">Suivant</button>';}
      function next(){nexts++;position++;show();}show();
    </script>`);
    const report={exercisesCompleted:0,actions:[]};
    await runLearningLoop(page,'voltaire',{maxUnits:3},report,{wait:async()=>{}});
    assert.equal(report.exercisesCompleted,3);assert.deepEqual(await page.evaluate(()=>({answers,nexts})),{answers:3,nexts:2});
  }finally{await page?.close();await browser.close();}
});

test('7Speaking resumes the selected article after the catalogue redirects to login',async()=>{
  const {prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const browser=await connectFixtureBrowser();let page;
  const host='https://user.7speaking.com';
  try {
    page=await browser.contexts()[0].newPage();
    await page.route(host+'/**',route=>{
      const url=new URL(route.request().url());
      const choice=`<div class="carousel__items"><div class="MuiButtonBase-root" role="button"
        onclick="localStorage.setItem('opens', Number(localStorage.getItem('opens')||0)+1);
          location.href=localStorage.getItem('renewed')?'/document/42':'/login'">Article choisi Vidéo 20min</div></div>`;
      const other='<a href="/document/45">Autre article</a>';
      const body=url.pathname==='/login'?'<input type="password">':url.pathname==='/document/42'?'<h1>Article choisi</h1>':
        url.searchParams.has('renewed')?other+choice:choice+other;
      return route.fulfill({ contentType:'text/html; charset=utf-8',body });
    });
    await page.goto(host+'/home');
    const diagnostics={};let selections=0,logins=0;
    await prepareLearningNavigation(page,'seven',{
      choose:async choices=>{selections++;return choices.find(item=>item.title.startsWith('Article choisi'));},
      reauthenticate:async()=>{
        logins++;
        await page.evaluate(()=>localStorage.setItem('renewed','yes'));
        await page.goto(host+'/home?renewed=1');
      }
    },diagnostics);
    assert.deepEqual([selections,logins,diagnostics.status],[1,1,'ready']);
    assert.equal(new URL(page.url()).pathname,'/document/42');
    assert.equal(await page.evaluate(()=>localStorage.getItem('opens')),'2');
  }finally{await page?.close();await browser.close();}
});

test('7Speaking discovers current personal cards and deduplicates carousels before opening a document',async()=>{
  const {readLearningNavigation,prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://user.7speaking.com/home');
    await page.setContent(`<a href="/workshop/exams-tests/myexam">Tests et examens</a><div class="learningSection__scrollableList__content"><div class="grid"><div><div role="button" class="MuiButtonBase-root" onclick="history.pushState({},'', '/document/42');document.body.innerHTML='<div class=appBarTabs__testTab role=button>Test de compréhension</div>'">Actualités<br>Une vidéo à étudier<br>2 Vidéo 20min</div></div><div role="button" class="MuiButtonBase-root">Vocabulaire<br>Nourriture et aliments — p1</div></div></div><div class="carousel__items"><div role="button" class="MuiButtonBase-root">Actualités<br>Une vidéo à étudier<br>2 Vidéo 20min</div><div aria-hidden="true"><div role="button" class="MuiButtonBase-root">Invisible Vidéo 20min</div></div></div>`);
    const state=await page.evaluate(readLearningNavigation,'seven');assert.equal(state.kind,'catalog');assert.equal(state.choices.length,1);assert.match(state.choices[0].title,/Une vidéo/);
    const diagnostics={};await prepareLearningNavigation(page,'seven',{choose:async choices=>choices[0]},diagnostics);
    assert.equal(diagnostics.status,'ready');assert.equal(page.url(),'https://user.7speaking.com/document/42');
    const exercise=await page.evaluate(readLearningPage,{provider:'seven'});assert.equal(exercise.kind,'action');assert.equal(exercise.actions[0].text,'Test de compréhension');
  }finally{await page?.close();await browser.close();}
});

test('7Speaking opens the reachable copy when a clipped carousel contains the same document', async () => {
  const { readLearningNavigation, prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/home');
    const label = "Sur l'interview de Guzman par Sean Penn<br>3<br>Vidéo<br>20min";
    await page.setContent(`<div class="carousel__items" style="width:240px;overflow:clip">
      <div role="button" class="MuiButtonBase-root" style="margin-left:400px;width:240px" onclick="window.wrong=true">${label}</div>
      </div><div class="learningSection__scrollableList__content">
      <div role="button" class="MuiButtonBase-root" onclick="history.pushState({},'', '/document/42')">${label}</div></div>`);
    const state = await page.evaluate(readLearningNavigation, 'seven');
    assert.equal(state.choices.length, 1);
    assert.equal(state.choices[0].index, 1);
    const diagnostics = {};
    await prepareLearningNavigation(page, 'seven', {}, diagnostics);
    assert.equal(diagnostics.status, 'ready');
    assert.equal(await page.evaluate(() => Boolean(window.wrong)), false);
    assert.match(page.url(), /\/document\/42$/);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking authenticates in the opened login tab instead of creating another', async () => {
  const { prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const browser = await connectFixtureBrowser();
  let original, active;
  try {
    original = await browser.contexts()[0].newPage();
    await original.goto('https://user.7speaking.com/home');
    await original.setContent('<div class="carousel__items"><button role="button" class="MuiButtonBase-root" onclick="window.open(\'/login\', \'_blank\')">Entretien Vidéo 20min</button></div>');
    let authentications = 0;
    await prepareLearningNavigation(original, 'seven', {
      onPageChange: page => { active = page; },
      reauthenticate: async () => {
        assert.ok(active && active !== original);
        assert.equal(new URL(active.url()).pathname, '/login');
        authentications++;
        await active.goto('https://user.7speaking.com/document/37');
      }
    });
    assert.equal(authentications, 1);
    assert.equal(new URL(active.url()).pathname, '/document/37');
    assert.equal(original.isClosed(), false);
  } finally { await active?.close(); await original?.close(); await browser.close(); }
});

test('7Speaking opens an exact video from global search results', async () => {
  const { prepareLearningNavigation } = require('./app/adapters/learning-navigation.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/search-results');
    await page.setContent(`<div class="MuiButtonBase-root" role="button" onclick="history.pushState({},'', '/document/11622')">
      <div class="list__title"><h3>Sur l'interview de Guzman par Sean Penn</h3></div>3 Vidéo 20min</div>`);
    await prepareLearningNavigation(page, 'seven', {choose: choices => choices.find(choice => /Guzman/.test(choice.title))});
    assert.match(page.url(), /\/document\/11622$/);
  } finally { await page?.close(); await browser.close(); }
});

test('Voltaire identifies the visible synonym and email anomaly during regular training', async () => {
  const { readLearningPage } = require('./app/adapters/learning-page.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<p>Cliquez sur le mot ou le groupe de mots dont le sens est le plus proche.</p>
      <b>Adjacent</b><div tabindex="0">Supposé</div><div tabindex="0">Voisin</div>`);
    await page.evaluate(() => {
      document.querySelector('[tabindex="0"]').__reactFiber$fixture = {memoizedProps: {exercise: {
        id: 1, type: 'pick_out_nearest', instructionWord: 'Adjacent', words: [{text: 'Voisin', isAnswer: true}]
      }}};
    });
    const read = () => page.evaluate(readLearningPage, {provider: 'voltaire', timedAssessment: 'initial-assessment'});
    const vocab = await read();
    assert.equal(vocab.kind, 'answer');
    assert.equal(vocab.actions[0].text, 'Voisin');
    await page.setContent(`<p>Ce courriel professionnel va être envoyé.</p>
      <span data-testid="span" tabindex="0">Première anomalie</span>
      <span data-testid="span" tabindex="0">Deuxième anomalie</span><button>Envoyer (il n’y a pas de faute)</button>`);
    await page.evaluate(() => {
      document.querySelector('span').__reactFiber$fixture = {memoizedProps: {exercise: {
        id: 2, type: 'click_on_email', hasMistake: true, emailContent: {body: [
          {text: 'Première anomalie</b>', mistake: true}, {text: 'Deuxième anomalie', mistake: true}
        ]}
      }}};
    });
    const email = await read();
    assert.equal(email.kind, 'answer');
    assert.equal(email.actions[0].text, 'Première anomalie');
    await page.setContent(`<p>Ce courriel professionnel va être envoyé.</p>
      <span data-testid="span" tabindex="0">CC : <span data-testid="span" tabindex="0">_____</span></span>
      <span data-testid="span" tabindex="0">Objet : <span data-testid="span" tabindex="0">_____</span></span>`);
    await page.evaluate(() => {
      document.querySelector('span').__reactFiber$fixture = {memoizedProps: {exercise: {
        id: 3, type: 'click_on_email', hasMistake: true, emailContent: {header: {object: [{text: '', mistake: true}]}}
      }}};
    });
    const header = await read();
    assert.equal(header.kind, 'answer');
    assert.equal(header.actions[0].index, 3);
    await page.setContent(`<p>Cliquez sur l’anomalie identifiée dans ce message.</p>
      <div tabindex="0">Le ton est froid.</div><div tabindex="0">Le motif est absent.</div><button disabled>Valider</button>`);
    await page.evaluate(() => {
      document.querySelector('[tabindex="0"]').__reactFiber$fixture = {memoizedProps: {exercise: {
        id: 4, type: 'email_pick_out_one', options: [{text: 'Le motif est absent.', isAnswer: true}]
      }}};
    });
    const emailChoice = await read();
    assert.equal(emailChoice.kind, 'answer');
    assert.equal(emailChoice.actions[0].text, 'Le motif est absent.');
    await page.setContent(`<h2>Carré de choix</h2><p>Vous écrivez à vos partenaires.</p>
      <div tabindex="0">Salut,</div><div tabindex="0">Bonjour à toutes et à tous,</div>`);
    await page.evaluate(() => {
      document.querySelector('[tabindex="0"]').__reactFiber$fixture = {memoizedProps: {exercise: {
        id: 5, type: 'pick_out_one', sentence: 'Vous écrivez à vos partenaires.',
        words: [{text: 'Bonjour à toutes et à tous,', isAnswer: true}]
      }}};
    });
    const square = await read();
    assert.equal(square.kind, 'answer');
    assert.equal(square.actions[0].text, 'Bonjour à toutes et à tous,');
  } finally { await page?.close(); await browser.close(); }
});

test('navigation refuses an external activity link without opening another site',async()=>{
  const {prepareLearningNavigation}=require('./app/adapters/learning-navigation.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://compte.groupe-voltaire.fr/user/list');
    await page.setContent('<section><h2>Projet Voltaire</h2><a href="https://outside.test/tool/pv/">ENTRAÎNEMENT</a></section>');
    await assert.rejects(prepareLearningNavigation(page,'voltaire'),/domaine non pris en charge/);
    assert.equal(page.url(),'https://compte.groupe-voltaire.fr/user/list');
  }finally{await page?.close();await browser.close();}
});

test('Voltaire targets segmented data by its exact span and handles a focusable no-mistake wrapper',async()=>{
  const {readLearningPage,applyLearningAction}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<div id="words"><div tabindex="0">Nos</div><div tabindex="0">amis</div><div tabindex="0" onclick="window.chosen='habites'">habites</div><div tabindex="0">au</div><div tabindex="0">troisième</div><div tabindex="0">étage.</div></div><div tabindex="0"><button role="button" onclick="window.chosen='none'">IL N'Y A PAS DE FAUTE</button></div><script>
      window.exercise={id:7,type:'click_on_mistake',hasMistake:true,sentence:[{text:'Nos amis'},{text:'habites',mistake:true},{text:'au troisième étage.'}]};
      for(const el of document.querySelectorAll('#words div'))el.__reactFiber$test={memoizedProps:{exercises:[exercise]},return:null};
    </script>`);
    let state=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.equal(state.kind,'answer');assert.equal(state.actions[0].text,'habites');await applyLearningAction(page,state.actions[0]);assert.equal(await page.evaluate(()=>chosen),'habites');
    await page.evaluate(()=>{exercise.hasMistake=false;delete exercise.sentence[1].mistake;});
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.equal(state.kind,'answer');assert.equal(state.actions[0].text,"IL N'Y A PAS DE FAUTE");
    await applyLearningAction(page,state.actions[0]);assert.equal(await page.evaluate(()=>chosen),'none');
    // Same word occurs twice: only the marked occurrence has the right span.
    await page.setContent(`<div tabindex="0">mot</div><div tabindex="0">ami</div><div tabindex="0" onclick="window.correct=true">mot</div><script>for(const el of document.querySelectorAll('[tabindex]'))el.__reactFiber$x={memoizedProps:{exercise:{id:8,type:'click_on_word',sentence:[{text:'mot ami'},{text:'mot',clue:true}]}},return:null};</script>`);
    state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.actions[0].index,2);
    await applyLearningAction(page,state.actions[0]);assert.equal(await page.evaluate(()=>correct),true);
  }finally{await page?.close();await browser.close();}
});

for(const provider of ['yquest','seven','voltaire'])test(provider+' saved credentials log in through the native form once and keep CSRF without exposing secrets',async()=>{
  const os=require('node:os'),path=require('node:path');
  const {saveCredentials,getCredentials,credentialFile}=require('./app/credentials.cjs');
    const {ensureAuthenticated,AUTH_SITES}=require('./app/authentication.cjs');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'comet-auth-browser-'));
  const browser=await connectFixtureBrowser();let page;
  try{
    const username='fixture@example.test',password=' Spécial # " \\ $() 😀 ';
    saveCredentials(directory,{provider,username,password,enabled:true});
    page=await browser.contexts()[0].newPage();let posts=0;const posted=[];
    const login=AUTH_SITES[provider].login;
    const success=provider==='voltaire'?'https://exercices.projet-voltaire.fr/entrainement':AUTH_SITES[provider].home;
    const marker=provider==='seven'?'<div id="root">Home</div>':provider==='yquest'?'<a href="/home/events">Parcours</a>':'<div tabindex="0">Entraînement</div>';
    await page.route('**/*',async route=>{
      if(route.request().method()==='POST'){
        posts++;posted.push(route.request().postData());
        await route.fulfill({contentType:'text/html; charset=utf-8',body:`<script>location.replace(${JSON.stringify(success)})</script>`});return;
      }
      if(route.request().url()===login){
        await route.fulfill({contentType:'text/html',body:`<meta charset="utf-8"><form method="post" action="${login}"><input type="hidden" name="csrf-token" value="fixture-csrf"><input name="email" id="email" autocomplete="email"><input name="password" type="password" autocomplete="current-password"><button type="submit" disabled>Se connecter</button></form><form><input type="email" id="newsletter"></form><script>document.querySelector('form').addEventListener('input',()=>{document.querySelector('button').disabled=!(document.querySelector('[name=email]').value&&document.querySelector('[name=password]').value);});</script>`});return;
      }
      await route.fulfill({contentType:'text/html',body:marker+(provider==='seven'?'<script>localStorage.setItem("sessionId","fixture-session")</script>':'')});
    });
    await page.goto(login);const diagnostics={};
    await ensureAuthenticated(page,provider,{credentials:getCredentials(credentialFile(directory),provider),diagnostics,timeoutMs:5000}).catch(async error=>{const state=await page.evaluate(require('./app/authentication.cjs').readAuthState,provider);throw new Error(error.code+' '+JSON.stringify({state,diagnostics,posts,url:page.url()}));});
    assert.equal(diagnostics.status,'connected');assert.equal(posts,1);assert.equal(page.url(),success);
    const data=new URLSearchParams(posted[0]);assert.equal(data.get('email'),username);assert.equal(data.get('password'),password);assert.equal(data.get('csrf-token'),'fixture-csrf');
    assert.equal(JSON.stringify(diagnostics).includes(password),false);
    await ensureAuthenticated(page,provider,{credentials:getCredentials(credentialFile(directory),provider)});
    assert.equal(posts,1);
  }finally{await page?.close();await browser.close();fs.rmSync(directory,{recursive:true,force:true});}
});

test('authentication never fills a password when a first-party login form posts to an external origin',async()=>{
  const {ensureAuthenticated}=require('./app/authentication.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://user.7speaking.com/login');
    await page.setContent('<form action="https://external.test"><input name="username"><input type="password"><button type="submit">Connexion</button></form>');
    await assert.rejects(ensureAuthenticated(page,'seven',{credentials:{username:'fixture',password:'secret-fixture',enabled:true}}),e=>e.code==='AUTH_UNTRUSTED_ORIGIN');
    assert.equal(await page.locator('input[type=password]').inputValue(),'');assert.equal(await page.locator('input[name=username]').inputValue(),'');
  }finally{await page?.close();await browser.close();}
});

test('YQuest school SSO follows Microsoft username and password steps sequentially and confirms the app session',async()=>{
  const {ensureAuthenticated}=require('./app/authentication.cjs');const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    await page.route('https://ynov.vimtails.fr/auth/login',route=>route.fulfill({contentType:'text/html',body:`<app-login><input id="email"><button onclick="location.href='https://login.microsoftonline.com/tenant'">Continuer avec mon école</button></app-login>`}));
    await page.route('https://login.microsoftonline.com/tenant',route=>route.fulfill({contentType:'text/html',body:`<form action="https://login.microsoftonline.com/tenant/login" onsubmit="event.preventDefault();if(document.querySelector('#i0116')){window.email=document.querySelector('#i0116').value;document.querySelector('form').innerHTML='<input type=password id=i0118><input id=idSIButton9 type=submit value=Connexion>';}else{if(window.email!=='fixture@example.test'||document.querySelector('#i0118').value!=='fixture-password')throw Error('wrong credential');location.href='https://ynov.vimtails.fr/home/dashboard';}"><input id="i0116"><input id="idSIButton9" type="submit" value="Suivant"></form>`}));
    await page.route('https://ynov.vimtails.fr/home/dashboard',route=>route.fulfill({contentType:'text/html',body:'<a href="/home/events">Parcours</a>'}));
    await page.goto('https://ynov.vimtails.fr/auth/login');const diagnostics={};
    await ensureAuthenticated(page,'yquest',{credentials:{username:'fixture@example.test',password:'fixture-password',enabled:true},diagnostics});
    assert.equal(diagnostics.status,'connected');assert.equal(diagnostics.submissions,2);assert.equal(page.url(),'https://ynov.vimtails.fr/home/dashboard');
  }finally{await page?.close();await browser.close();}
});

test('Studio saves and deletes accounts through the UI and reloads only public account metadata',async()=>{
  const os=require('node:os'),path=require('node:path');const store=require('./app/credentials.cjs');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'comet-accounts-ui-'));const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.exposeBinding('accountFixture',(_,action,payload)=>action==='read'?store.credentialStatus(directory):action==='save'?store.saveCredentials(directory,payload):store.deleteCredentials(directory,payload));
    await page.route('https://studio.test/**',async route=>{const p=new URL(route.request().url()).pathname;const file=p==='/app.js'?'app/renderer/app.js':p==='/styles.css'?'app/renderer/styles.css':'app/renderer/index.html';await route.fulfill({contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(file,'utf8')});});
    await page.addInitScript(({settings,adapters})=>{window.comet={bootstrap:async()=>({settings,adapters,version:'test',platform:'win32',history:[],busy:false,session:null}),history:async()=>[],onUpdate:()=>{},onChange:()=>{},credentials:()=>accountFixture('read'),saveCredentials:value=>accountFixture('save',value),deleteCredentials:id=>accountFixture('delete',id)};},{settings:require('./app/settings.cjs').DEFAULTS,adapters:require('./app/adapters/index.cjs').listAdapters()});
    await page.goto('https://studio.test/');await page.locator('[data-view=accounts]').click();
    await page.locator('#seven-username').fill('fixture@example.test');await page.locator('#seven-password').fill('fixture-password');await page.locator('[data-credential=seven] button[type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('[data-credential=seven] .account-status').textContent.includes('Compte enregistré'));
    assert.equal(await page.locator('#seven-password').inputValue(),'');assert.equal(store.getCredentials(store.credentialFile(directory),'seven').password,'fixture-password');
    await page.reload();await page.locator('[data-view=accounts]').click();await page.waitForFunction(()=>document.querySelector('#seven-username').value==='fixture@example.test');
    assert.equal(await page.locator('#seven-password').inputValue(),'');assert.equal((await page.locator('body').innerText()).includes('fixture-password'),false);
    await page.locator('[data-delete-account=seven]').click();await page.waitForFunction(()=>document.querySelector('[data-credential=seven] .account-status').textContent==='Aucun compte enregistré');
    assert.equal(store.credentialStatus(directory).accounts.seven.hasPassword,false);assert.deepEqual(errors,[]);
  }finally{await page?.close();await browser.close();fs.rmSync(directory,{recursive:true,force:true});}
});

test('scroll and pointer action tolerate a moving button and refuse an overlay without a click',async()=>{
  const {pointerClick,scrollTarget}=require('./app/adapters/pointer-action.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    await page.setContent(`<style>@keyframes move{from{transform:translateX(0)}to{transform:translateX(4px)}}button{animation:move .15s infinite alternate;margin-top:1500px;width:150px;height:50px}</style><button onclick="window.clicks=(window.clicks||0)+1">VÉRIFIER</button>`);
    const button=page.locator('button');
    // The failing Playwright stability operation is deliberately unavailable.
    button.scrollIntoViewIfNeeded=()=>{throw Error('Must not wait for animation frames');};
    await scrollTarget(button,1000);
    await pointerClick(page,button,{timeout:1500,steps:30});
    assert.equal(await page.evaluate(()=>clicks),1);
    await page.evaluate(()=>{const cover=document.createElement('div');cover.style.cssText='position:fixed;inset:0;background:#fff;z-index:100';document.body.append(cover);});
    await assert.rejects(pointerClick(page,button,{timeout:300,steps:1}),e=>e.code==='TARGET_NOT_REACHABLE');
    assert.equal(await page.evaluate(()=>clicks),1);
  }finally{await page?.close();await browser.close();}
});

test('7Speaking quiz retrieval uses the authenticated page once and surfaces a 429 without retrying',async()=>{
  const {fetchSevenQuiz}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://user.7speaking.com/quiz/news/42');
    await page.evaluate(()=>localStorage.setItem('sessionId','fixture-local-only'));
    let requests=0;
    await page.route('https://platform.7speaking.com/apiws/quiz.cfc?**',async route=>{
      requests++;const url=new URL(route.request().url());
      assert.equal(url.searchParams.get('method'),'getquiz');assert.equal(url.searchParams.get('sourceid'),'42');
      await route.fulfill({status:429,headers:{'access-control-allow-origin':'https://user.7speaking.com'},body:'rate limited'});
    });
    await assert.rejects(page.evaluate(fetchSevenQuiz,'42'),/HTTP 429/);
    assert.equal(requests,1);
    await assert.rejects(page.evaluate(fetchSevenQuiz,'42&method=other'),/invalide/);assert.equal(requests,1);
  }finally{await page?.close();await browser.close();}
});

test('7Speaking reports an invalid quiz payload before planning any action',async()=>{
  const {fetchSevenQuiz}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/quiz/news/42');
    await page.evaluate(()=>localStorage.setItem('sessionId','fixture-local-only'));
    await page.route('https://platform.7speaking.com/apiws/quiz.cfc?**',route=>route.fulfill({
      headers:{'access-control-allow-origin':'https://user.7speaking.com'},json:{payload:{questions:{data:{}}}}
    }));
    await assert.rejects(page.evaluate(fetchSevenQuiz,'42'),/sans liste de questions/);
  }finally{await page?.close();await browser.close();}
});

test('onboarding feedback with ordinary words is reported as a rejection after asynchronous validation',async()=>{
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    await page.setContent(`<div class="crumb__progress">1 / 6</div><ac-code-editor><button class="btn-submit" onclick="this.disabled=true;setTimeout(()=>{this.disabled=false;document.querySelector('.feedback').className='feedback feedback--ko';document.querySelector('.feedback').textContent='Il manque le meuble demandé.';},120)">VÉRIFIER</button><div class="feedback"></div></ac-code-editor>`);
    const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page});vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
    await assert.rejects(vm.runInContext('validateInterface(page,{kind:"code"})',context),e=>e.code==='YQUEST_VALIDATION_FAILED'&&/meuble demandé/.test(e.details));
  }finally{await page?.close();await browser.close();}
});

test('7Speaking uses the active question and visible option when titles repeat and choices are reordered', async()=>{
  const {readLearningPage,applyLearningAction}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/quiz/news/42');
    await page.setContent(`<button onclick="wrong++">Suivant</button><button onclick="wrong++">Valider</button>
      <section class="question"><h2 class="question__title">Choose the word</h2>
      <div class="answer-container">
        <button value="0" onclick="window.chosen=this.textContent">Progress</button>
        <button value="1" onclick="window.chosen=this.textContent">Grammar</button>
      </div>
      <div class="question__btns__container"><button>Valider</button></div></section>
      <script>
        window.wrong=0;
        const options=[{id:'a',value:'Grammar'},{id:'b',value:'Progress'}];
        const make=(id,answer)=>({id,variant:'choice',question:'Choose the word',answerOptions:{options,answer:[{id:answer}]}});
        window.quiz={questions:{data:[make(1,'a'),make(2,'b')]}};
      </script>`);
    let quiz=await page.evaluate(()=>window.quiz);
    let state=await page.evaluate(readLearningPage,{provider:'seven',quiz});
    assert.equal(state.kind,'waiting');assert.match(state.message,/même intitulé/);
    await page.evaluate(()=>{
      document.querySelector('.question__title').__reactFiber$fixture={memoizedProps:{question:window.quiz.questions.data[1]}};
    });
    state=await page.evaluate(readLearningPage,{provider:'seven',quiz});
    assert.equal(state.kind,'answer');assert.match(state.key,/question:2:/);
    assert.equal(state.actions[0].text,'Progress');
    assert.match(state.actions[1].selector,/question__btns__container/);
    await applyLearningAction(page,state.actions[0]);
    assert.deepEqual(await page.evaluate(()=>[window.chosen,window.wrong]),['Progress',0]);
    await page.locator('.question__btns__container button').evaluate(el=>{el.textContent='Suivant';});
    state=await page.evaluate(readLearningPage,{provider:'seven',quiz});
    assert.equal(state.kind,'action');assert.match(state.key,/next:2:/);
  }finally{await page?.close();await browser.close();}
});

test('7Speaking waits for an editable field and reports an expired session', async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://user.7speaking.com/quiz/news/42');
    await page.setContent('<div hidden><input type="password"></div><h2 class="question__title">Complete the sentence</h2><div class="answer-container"><input type="hidden"><input readonly></div><div class="question__btns__container"><button>Valider</button></div>');
    const args={provider:'seven',quiz:{questions:{data:[{id:3,question:'Complete the sentence',variant:'fill',answerOptions:{answer:[{value:'hello'}]}}]}}};
    const read=()=>page.evaluate(readLearningPage,args);
    assert.equal((await read()).kind,'waiting');
    await page.locator('input[readonly]').evaluate(el=>{el.readOnly=false;});
    assert.equal((await read()).actions[0].value,'hello');
    await page.goto('https://user.7speaking.com/login');
    assert.equal((await read()).kind,'blocked');
  }finally{await page?.close();await browser.close();}
});

test('7Speaking native connector reads choices, fills text and confirms two questions without an Assistant',async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://user.7speaking.com/quiz/news/42');
    await page.setContent(`<div class="question__form"><h2 class="question__title">Choose the word</h2><div class="answer-container"><button value="0" onclick="window.answer='bad';document.querySelector('#submit').disabled=false">Bad</button><button value="1" onclick="window.answer='good';setTimeout(()=>document.querySelector('#submit').disabled=false,100)">Good</button></div><div class="question__btns__container"><button id="submit" disabled onclick="submit()">Valider</button></div></div><script>
      window.calls=[];window.step=0;const form=document.querySelector('.question__form');
      const questions=[{id:1,question:'Choose the word',variant:'choice',answerOptions:{options:[{id:'a'},{id:'b'}],answer:[{id:'b',value:'Good'}]}}];
      form.__reactFiber$fixture={memoizedProps:{questions},return:null};
      function submit(){
        calls.push(answer);
        if(step++===0){
          if(answer!=='good')throw Error('wrong choice');
          document.querySelector('.question__title').textContent='Complete';
          document.querySelector('.answer-container').innerHTML='<input>';
          const input=document.querySelector('input');
          input.oninput=event=>{if(!event.isTrusted)input.value='';};
          input.onblur=()=>{
            window.answer=input.value;
            document.querySelector('#submit').insertAdjacentHTML('beforebegin','<button>Help</button>');
          };
          questions[0]={id:2,question:'Complete',variant:'fill',answerOptions:{answer:[{id:'x',value:'a new answer'}]}};
        }else{
          if(answer!=='a new answer')throw Error('wrong fill');
          document.body.innerHTML='<div class="result-container">Finished</div>';
        }
      }
    </script>`);
    assert.equal((await page.evaluate(readLearningPage,{provider:'seven'})).kind,'answer');
    const report={exercisesCompleted:0,actions:[]};
    await runLearningLoop(page,'seven',{maxUnits:2},report,{wait:async()=>{}});
    assert.equal(report.exercisesCompleted,2);assert.deepEqual(await page.evaluate(()=>calls),['good','a new answer']);
  }finally{await page?.close();await browser.close();}
});

test('Voltaire matches the exact sentence and repeated-word position, then handles no-mistake',async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://exercices.projet-voltaire.fr/entrainement');
    await page.setContent(`<div id="words"><div tabindex="0" onclick="choose(0)">mot</div><div tabindex="0" onclick="choose(1)">mot</div></div><script>
      window.calls=[];window.stage=0;const ex={id:1,type:'click_on_mistake',hasMistake:true,sentence:[{text:'mot'},{text:'mot',mistake:true}]};
      function bind(){for(const el of document.querySelectorAll('#words div'))el.__reactFiber$fixture={memoizedState:{memoizedState:[ex],next:null},return:null};}bind();
      function choose(n){calls.push(n);if(stage++===0){if(n!==1)throw Error('wrong repeated word');ex.id=2;ex.hasMistake=false;ex.sentence=[{text:'Une'},{text:'phrase'}];document.querySelector('#words').innerHTML='<div tabindex="0">Une</div><div tabindex="0">phrase</div><div tabindex="0" onclick="choose(2)">Il n’y a pas de faute</div>';bind();}else{document.body.innerHTML='<button>Suivant</button>';}}
    </script>`);
    const state=await page.evaluate(readLearningPage,{provider:'voltaire'});assert.equal(state.actions[0].index,1);
    const report={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{maxUnits:2},report,{wait:async()=>{}});
    assert.equal(report.exercisesCompleted,2);assert.deepEqual(await page.evaluate(()=>calls),[1,2]);
  }finally{await page?.close();await browser.close();}
});

test('Voltaire classifies cards before validating and never accepts a fuzzy sentence match',async()=>{
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();await page.goto('https://exercices.projet-voltaire.fr/exercice');
    await page.setContent(`<p>Cliquer / Déposer</p><div tabindex="0" id="card" onclick="window.selected=true">Phrase exacte</div><div class="r-vacyoi" onclick="place(this)">Correct</div><div class="r-vacyoi">Incorrect</div><button onclick="window.checked=!!document.querySelector('.r-vacyoi #card');document.body.innerHTML='<button>Suivant</button>'">Valider</button><script>
      const ex={id:9,type:'drag_and_drop',columns:[{instruction:'Correct',words:['Phrase exacte']},{instruction:'Incorrect',words:[]}]};document.querySelector('#card').__reactFiber$fixture={memoizedProps:{exercises:[ex]},return:null};
      function place(zone){if(!window.selected)throw Error('not selected');zone.append(document.querySelector('#card'));}
    </script>`);
    const r={exercisesCompleted:0,actions:[]};await runLearningLoop(page,'voltaire',{},r,{wait:async()=>{}});
    assert.equal(r.exercisesCompleted,1);assert.equal(await page.evaluate(()=>checked),true);
    await page.setContent(`<div tabindex="0" id="word">Une phrase presque identique</div><script>document.querySelector('#word').__reactFiber$x={memoizedProps:{exercises:[{id:1,type:'click_on_word',sentence:[{text:'Une phrase différente',clue:true}]}]},return:null};</script>`);
    assert.equal((await page.evaluate(readLearningPage,{provider:'voltaire'})).kind,'waiting');
  }finally{await page?.close();await browser.close();}
});

test('Studio exposes both native connectors and persists their controls through the interface',async()=>{
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://studio.test/**',async route=>{
      const path=new URL(route.request().url()).pathname;
      const file=path==='/app.js'?'app/renderer/app.js':path==='/styles.css'?'app/renderer/styles.css':'app/renderer/index.html';
      await route.fulfill({contentType:path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(file,'utf8')});
    });
    await page.addInitScript(({defaults,adapters})=>{
      window.saved=[];window.starts=[];window.openings=[];window.comet={bootstrap:async()=>({settings:defaults,adapters,version:'test',platform:'win32',history:[],busy:false,session:null}),history:async()=>[],onUpdate:()=>{},onChange:()=>{},openBrowser:async id=>{openings.push(id);return {success:true};},
      saveSettings:async value=>{saved.push(value);return value;},start:async(id,value)=>{starts.push({id,value});return {id:'fixture',name:'Fixture',status:'success',startedAt:new Date().toISOString(),logs:[]};}};
    },{defaults:require('./app/settings.cjs').DEFAULTS,adapters:require('./app/adapters/index.cjs').listAdapters()});
    await page.goto('https://studio.test/');await page.waitForFunction(()=>!document.querySelector('#start').disabled);
    await page.locator('#adapter').selectOption('seven');await page.locator('#learning-min').fill('250');await page.locator('#learning-max').fill('500');await page.locator('#learning-next').uncheck();await page.locator('#start').click();
    await page.waitForFunction(()=>window.starts.length===1);
    assert.deepEqual(await page.evaluate(()=>({id:starts[0].id,min:saved[0].learningDelayMin,max:saved[0].learningDelayMax,next:saved[0].learningAutoNext})),{id:'seven',min:250,max:500,next:false});
    await page.locator('.nav-item[data-view="integrations"]').click();await page.locator('#use-voltaire').click();
    assert.equal(await page.locator('#adapter').inputValue(),'voltaire');assert.equal(await page.locator('#site-host').textContent(),'projet-voltaire.fr');
    await page.locator('.nav-item[data-view="help"]').click();await page.locator('#open-browser').click();
    await page.waitForFunction(()=>window.openings.length===1);assert.deepEqual(await page.evaluate(()=>openings),['voltaire']);
    assert.deepEqual(errors,[]);
  }finally{await page?.close();await browser.close();}
});

test('MediSync B1 reads its own Consignes panel and validates the MySQL workbench result',async()=>{
  const {readWorkspace,readSQLContext}=require('./app/adapters/code-workspace.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    await page.setContent(`<div class="sql-editor-wrap__panel"><div class="tabs"><button class="tab active" onclick="choose(this,'Cours')"> Cours </button><button class="tab" onclick="choose(this,'Compte les patients.')"> Consignes </button></div><div class="tab-content"><div class="markdown-content">Cours</div></div></div>
      <app-sql-workbench><div class="sql-wb__sidebar"><button class="sql-wb__table-item" onclick="structure('patient : id_patient, nom_patient, prenom')">patient</button><button class="sql-wb__table-item" onclick="structure('consultation : id_patient, date_consultation')">consultation</button></div>
      <button onclick="document.querySelector('#sql-pane').hidden=false;document.querySelector('#structure').hidden=true">SQL</button><button onclick="structure('patient : id_patient, nom_patient, prenom')">Structure</button>
      <div id="sql-pane" class="sql-wb__panel"><div class="monaco-editor" style="width:500px;height:100px"></div><div class="sql-wb__actions"><button onclick="runSql(this)">Exécuter</button><button onclick="checkSql()">Valider l'exercice</button></div><section class="sql-wb__result"></section><section id="check"></section></div><section class="sql-wb__panel" id="structure" hidden></section></app-sql-workbench>
      <script>window.actions=[];function choose(button,text){document.querySelectorAll('.tab').forEach(e=>e.classList.remove('active'));button.classList.add('active');document.querySelector('.markdown-content').textContent=text;}
        const model={getLanguageId:()=>'sql',getValue:()=>'SELECT COUNT(*) FROM patient;'};
        window.monaco={editor:{getEditors:()=>[{getDomNode:()=>document.querySelector('.monaco-editor'),getModel:()=>model,getOption:()=>false}],EditorOption:{readOnly:91}}};
        function runSql(button){actions.push('run');button.disabled=true;setTimeout(()=>{document.querySelector('.sql-wb__result').textContent='8';button.disabled=false;},120);}
        function structure(text){document.querySelector('#sql-pane').hidden=true;document.querySelector('#structure').hidden=false;document.querySelector('#structure').textContent=text;}
        function checkSql(){actions.push('check');document.querySelector('#check').className='sql-wb__check sql-wb__check--passed';document.querySelector('#check').textContent='Résultat correct';}
      </script>`);
    const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page});
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
    assert.equal(await vm.runInContext('readExerciseInstructions(page)',context),'Compte les patients.');
    assert.equal((await readWorkspace(page)).files[0].content,'SELECT COUNT(*) FROM patient;');
    const schema=await readSQLContext(page);assert.match(schema,/nom_patient/);assert.match(schema,/date_consultation/);
    assert.deepEqual(await page.evaluate(()=>actions),[]);
    assert.equal((await vm.runInContext('validateInterface(page,{kind:"code"})',context)).accepted,true);
    assert.deepEqual(await page.evaluate(()=>actions),['run','check']);
  }finally{await page?.close();await browser.close();}
});

test('FastAPI installs a missing allowed module only in the virtual terminal and never changes source code',async()=>{
  const {ensureDevelopmentDependencies}=require('./app/adapters/development-dependencies.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    await page.setContent(`<vt-dev-session-container><div class="student-error">No module named 'fastapi'</div>
      <button onclick="document.querySelector('#terminal-tab').hidden=false">Sandbox</button><button onclick="window.editorShown=true">Éditeur</button>
      <button id="terminal-tab" hidden onclick="document.querySelector('vt-dev-session-terminal').hidden=false">Terminal</button>
      <textarea class="input-textarea">from fastapi import FastAPI</textarea>
      <vt-dev-session-terminal hidden><div id="output"></div><input class="term-input"></vt-dev-session-terminal></vt-dev-session-container>
      <script>window.commands=[];document.querySelector('input').onkeydown=event=>{if(event.key==='Enter'){commands.push(event.target.value);setTimeout(()=>{document.querySelector('#output').textContent+='Successfully installed fastapi';document.querySelector('.student-error').textContent='';},100);}};</script>`);
    const diagnostic={};await ensureDevelopmentDependencies(page,diagnostic);
    assert.equal(diagnostic.dependencies[0].success,true);
    assert.deepEqual(await page.evaluate(()=>commands),['pip install fastapi']);
    assert.equal(await page.locator('textarea').inputValue(),'from fastapi import FastAPI');
    assert.equal(await page.evaluate(()=>editorShown),true);
    await ensureDevelopmentDependencies(page,diagnostic);
    assert.equal(await page.evaluate(()=>commands.length),1);
    await page.locator('.student-error').evaluate(e=>e.textContent="No module named 'fastapi'");
    await assert.rejects(ensureDevelopmentDependencies(page,diagnostic),{code:'YQUEST_DEPENDENCY_REQUIRED'});
    await page.locator('.student-error').evaluate(e=>e.textContent="No module named 'bad;command'");
    await assert.rejects(ensureDevelopmentDependencies(page,{}),{code:'YQUEST_DEPENDENCY_REQUIRED'});
    assert.equal(await page.evaluate(()=>commands.length),1);
  }finally{await page?.close();await browser.close();}
});

test('audit read cache reuses a native browser response and preserves its decoded JSON', async()=>{
  const {createReadCache}=require('./tools/audit-read-cache.cjs');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    const errors=[];const cache=createReadCache({spacingMs:0,onError:error=>errors.push(error.message)});let reads=0;
    page.on('response',response=>cache.observe(response));
    await page.route('https://vimtails.com/track-api/api/**',route=>cache.handle({
      request:()=>route.request(),abort:()=>route.abort(),fulfill:value=>route.fulfill(value),
      continue:()=>{reads++;return route.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'application/json; charset=utf-8'},body:'{"title":"Consigne entière"}'});}
    }));
    await page.setContent('<p>Audit local</p>');
    const result=await page.evaluate(async()=>{
      const url='https://vimtails.com/track-api/api/exercises/1/progress';
      return [await(await fetch(url)).json(),await(await fetch(url)).json()];
    });
    assert.equal(reads,1);assert.equal(cache.stats.hits,1);assert.deepEqual(errors,[]);
    assert.deepEqual(result,[{title:'Consigne entière'},{title:'Consigne entière'}]);
  }finally{await page?.close();await browser.close();}
});

for (const fixture of [{name:'App.tsx',language:'TSX',initial:'export default () => null;'},
  {name:'main.py',language:'Python',initial:'from fastapi import FastAPI'}]) {
  test(`${fixture.language} development session opens Consigne and switches file-tree rows without touching close or delete`, async () => {
    const {readWorkspace}=require('./app/adapters/code-workspace.cjs');
    const browser=await connectFixtureBrowser();let page;
    try {
      page=await browser.contexts()[0].newPage();
      await page.setContent(`<aside class="dev-session-cours"><div class="markdown-content">Cours : Exercice réussi !</div></aside>
        <aside class="dev-session-consigne"><button onclick="document.querySelector('.dev-session-consigne__content').hidden=false">CONSIGNE</button>
        <div class="dev-session-consigne__content" hidden><div class="markdown-content">Consigne entière pour le vrai fichier.</div></div></aside>
        <ul><li class="node file active" aria-selected="true" onclick="selectFile(0)"><span class="label">${fixture.name}</span><button onclick="window.deletes++">Supprimer le fichier</button></li>
        <li class="node file" aria-selected="false" onclick="selectFile(1)"><span class="label">config.json</span><button onclick="window.deletes++">Supprimer le fichier</button></li></ul>
        <div class="file-tab active" title="${fixture.name}"><span class="file-tab-label">${fixture.name}</span><button title="Fermer" onclick="window.closes++">×</button></div>
        <textarea class="input-textarea"></textarea><input class="term-input" value="à préserver">
        <script>const files=${JSON.stringify([fixture.initial,'{"keep":true}'])};let active=0;window.deletes=0;window.closes=0;
        const area=document.querySelector('textarea');area.value=files[0];area.oninput=()=>files[active]=area.value;
        function selectFile(index){setTimeout(()=>{active=index;area.value=files[index];document.querySelectorAll('.node.file').forEach((e,i)=>e.setAttribute('aria-selected',String(i===index)));},100);}</script>`);
      const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page});
      vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
      const instructions=await vm.runInContext('readExerciseInstructions(page)',context);
      assert.equal(instructions,'Consigne entière pour le vrai fichier.');
      const workspace=await readWorkspace(page);
      assert.equal(workspace.language,fixture.language);
      assert.equal(workspace.files.length,2);
      assert.equal(workspace.files[0].content,fixture.initial);
      assert.equal(workspace.files[1].content,'{"keep":true}');
      assert.deepEqual(await page.evaluate(()=>({deletes,closes})),{deletes:0,closes:0});
      assert.equal(await page.locator('.term-input').inputValue(),'à préserver');
      const failed=fixture.language==='Python'?'<vt-dev-session-container><div class="results-panel active"><header class="results-head ko">Il reste des tests à corriger</header><li class="result-item ko">La route doit répondre 200</li></div></vt-dev-session-container>':'<li class="ro-test--fail">Le composant doit afficher le titre attendu</li>';
      const passed=fixture.language==='Python'?'<vt-dev-session-container><div class="results-panel active"><header class="results-head ok">✓ Tous les tests passent</header></div></vt-dev-session-container>':'<p>Exercice réussi !</p>';
      await page.evaluate(markup=>{const result=document.createElement('section');result.id='submission';document.body.append(result);const button=document.createElement('button');button.id='submit-test';button.textContent='SOUMETTRE';button.onclick=()=>result.innerHTML=markup;document.body.append(button);},failed);
      await assert.rejects(vm.runInContext('validateInterface(page,{kind:"code"})',context),error=>error.code==='YQUEST_VALIDATION_FAILED');
      await page.evaluate(markup=>document.querySelector('#submit-test').onclick=()=>document.querySelector('#submission').innerHTML=markup,passed);
      assert.equal((await vm.runInContext('validateInterface(page,{kind:"code"})',context)).accepted,true);
    } finally {await page?.close();await browser.close();}
  });
}

test('legacy HTML preview reads only the selected instructions, accepts a disabled filename label and waits for refreshed tests', async () => {
  const { readWorkspace, solveWorkspace } = require('./app/adapters/code-workspace.cjs');
  const browser = await connectFixtureBrowser(); let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <div class="left-panel"><div class="tabs">
        <button class="tab active"> Cours </button><button class="tab" onclick="selectInstructions(this)"> Consignes </button>
      </div><div class="tab-content"><div class="markdown-content">Cours : Exercice réussi !</div></div></div>
      <app-multi-file-code-editor><button class="file-tab" disabled>index.html</button><textarea class="input-textarea">&lt;p&gt;hello&lt;/p&gt;</textarea></app-multi-file-code-editor>
      <app-exercise-preview></app-exercise-preview>
      <button onclick="setTimeout(()=>document.querySelector('#result').textContent='Tous les tests passent, excellent travail !',180)">RAFRAÎCHIR L'APERÇU</button><div id="result"></div>
      <script>function selectInstructions(button){document.querySelectorAll('.tab').forEach(e=>e.classList.remove('active'));button.classList.add('active');document.querySelector('.markdown-content').textContent='';setTimeout(()=>document.querySelector('.markdown-content').textContent='Remplacer hello par salut. Conserver le paragraphe.',150);}</script>
    `);
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const workspace = await readWorkspace(page);
    assert.equal(workspace.files[0].name, 'index.html');
    assert.equal(workspace.files[0].content, '<p>hello</p>');
    assert.equal(workspace.language, 'HTML');
    const report = { steps: {} };
    const result = await solveWorkspace(page, {}, report, {
      readInstructions: async () => vm.runInContext('readExerciseInstructions(page)', context),
      request: async (_, prompt) => {
        assert.match(JSON.parse(prompt).instructions, /Remplacer hello par salut/);
        assert.doesNotMatch(JSON.parse(prompt).instructions, /Exercice réussi/);
        return JSON.stringify({ files: [{ name: 'index.html', content: '<p>salut</p>' }] });
      },
      insert: async (_, text, options) => { context.text = text; context.options = options; return vm.runInContext('insertAndMeasure(page,text,options)', context); },
      validate: async () => vm.runInContext('validateInterface(page,{kind:"code"})', context), backup: async () => {}
    });
    assert.equal(result.success, true);
    assert.equal(await page.locator('textarea').inputValue(), '<p>salut</p>');
  } finally { await page?.close(); await browser.close(); }
});

test('Monaco SQL reads the full model, preserves its IME textarea and executes once before validation', async () => {
  const { readWorkspace, solveWorkspace } = require('./app/adapters/code-workspace.cjs');
  const browser = await connectFixtureBrowser(); let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <app-pg-workbench><button onclick="document.querySelector('#editor-pane').hidden=false">Workbench</button><section id="editor-pane" hidden><div class="pg-wb__editor-bar"><code>requête.sql</code></div>
      <div class="monaco-editor" style="width:500px;height:100px"><textarea class="inputarea">IME à préserver</textarea></div>
      </section>
      <div class="pg-wb__actions"><button onclick="executeSQL(this)">Exécuter</button><button onclick="validateSQL()">Valider l'exercice</button></div>
      <div class="pg-wb__tabs-note">0 instruction</div><div class="pg-wb__panel"></div>
      <div class="pg-docs" pgDocsCourse hidden>Cours : SELECT 99;</div><div class="pg-docs" pgDocsInstructions>Retourner la valeur 2.</div>
      <div class="pg-docs" pgDocsSolution hidden>Solution cachée</div></app-pg-workbench><div id="result"></div>
      <script>
        let value='-- été 😀\\nSELECT 1;';window.actions=[];
        const model={getValue:()=>value,getFullModelRange:()=>({}),getLanguageId:()=>'sql'};
        const editor={getDomNode:()=>document.querySelector('.monaco-editor'),getModel:()=>model,getOption:()=>false,focus:()=>{},executeEdits:(_,edits)=>{value=edits[0].text;}};
        window.monaco={editor:{getEditors:()=>[editor],EditorOption:{readOnly:91}}};
        function executeSQL(button){actions.push('execute');button.disabled=true;setTimeout(()=>{document.querySelector('.pg-wb__panel').innerHTML='<table><tr><td>ERROR</td></tr></table>';button.disabled=false;},150);}
        function validateSQL(){actions.push('validate');const result=document.querySelector('#result');result.className=value.endsWith('SELECT 2;')?'pg-wb__check pg-wb__check--passed':'pg-wb__check pg-wb__check--failed';result.textContent='Objectifs vérifiés';}
      </script>
    `);
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const workspace = await readWorkspace(page);
    assert.equal(workspace.editorKind, 'monaco');
    assert.equal(workspace.files[0].name, 'requête.sql');
    assert.equal(workspace.files[0].content, '-- été 😀\nSELECT 1;');
    const result = await solveWorkspace(page, {}, { steps: {} }, {
      readInstructions: () => vm.runInContext('readExerciseInstructions(page)', context),
      request: async (_, prompt) => {
        assert.equal(JSON.parse(prompt).files[0].content, '-- été 😀\nSELECT 1;');
        return JSON.stringify({ files: [{ name: 'requête.sql', content: '-- été 😀\nSELECT 2;' }] });
      },
      insert: async (_, text, options) => { context.text=text;context.options=options;return vm.runInContext('insertAndMeasure(page,text,options)', context); },
      validate: async (_, options) => { context.options=options;return vm.runInContext('validateInterface(page,options)', context); }, backup: async () => {}
    });
    assert.equal(result.success, true);
    assert.deepEqual(await page.evaluate(() => actions), ['execute','validate']);
    assert.equal(await page.locator('textarea.inputarea').inputValue(), 'IME à préserver');
    await page.evaluate(()=>{window.executeSQL=button=>{actions.push('execute');document.querySelector('.pg-wb__panel').innerHTML='<div class="pg-wb__msg--error">Erreur SQL : colonne absente</div>';};});
    await assert.rejects(vm.runInContext('validateInterface(page,{kind:"code"})',context),error=>error.code==='YQUEST_VALIDATION_FAILED'&&/colonne absente/.test(error.details));
    assert.deepEqual(await page.evaluate(()=>actions),['execute','validate','execute']);
  } finally { await page?.close(); await browser.close(); }
});

test('TypeScript onboarding reads its quest and file, then recognizes a step change without a Go formatter', async () => {
  const { readWorkspace } = require('./app/adapters/code-workspace.cjs');
  const browser = await connectFixtureBrowser(); let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`<app-onboarding-launcher><ac-quest-panel><div class="quest">Déclare nom de type string.</div></ac-quest-panel>
      <span class="crumb__progress">Étape 1 / 4</span><ac-code-editor><span class="filename">fichier : <code>tabouret.ts</code></span>
      <app-highlighted-textarea language="typescript"><textarea class="input-textarea">const nom: string = "Tabouret";</textarea></app-highlighted-textarea>
      <button class="btn-submit" onclick="document.querySelector('.crumb__progress').textContent='Étape 2 / 4'">Valider l'étape</button></ac-code-editor></app-onboarding-launcher>`);
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const workspace=await readWorkspace(page);
    assert.equal(workspace.language,'TypeScript');assert.equal(workspace.files[0].name,'tabouret.ts');
    assert.match(await vm.runInContext('readExerciseInstructions(page)', context), /nom de type string/);
    assert.equal((await vm.runInContext('validateInterface(page,{kind:"code"})', context)).accepted,true);
    assert.equal(await vm.runInContext('activityNeedsManualAction(page)', context),false);
    await page.setContent('<app-mini-game-player><button>Commencer</button></app-mini-game-player>');
    assert.equal(await vm.runInContext('activityNeedsManualAction(page)', context),true);
  } finally { await page?.close(); await browser.close(); }
});

test('catalog selection reuses an already loaded events page without reopening the dashboard', async () => {
  const { selectCourseFromEvents }=require('./startup');
  const browser=await connectFixtureBrowser();let page;
  try{
    page=await browser.contexts()[0].newPage();
    let dashboards=0;
    await page.route('https://ynov.vimtails.fr/**',route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/home/dashboard')dashboards++;
      return route.fulfill({contentType:'text/html; charset=utf-8',body:url.pathname==='/home/events'
        ?'<a href="/auth/logout">Déconnexion</a><article class="ev" data-state="joined"><a class="ev-link" href="/events/javascript">JS commencé</a><button class="ev-cta" onclick="location.href=\'/events/javascript\'">Continuer</button></article>'
        :'<h1>Parcours choisi</h1>'});
    });
    await page.goto('https://ynov.vimtails.fr/home/events');
    const report={};
    await selectCourseFromEvents(page,report,{choose:async courses=>courses[0]});
    assert.equal(dashboards,0);
    assert.equal(report.selection.title,'JS commencé');
    assert.equal(report.selection.status,'opened');
    assert.match(page.url(),/\/events\/javascript$/);
  }finally{await page?.close();await browser.close();}
});

for (const fixture of [
  { language: 'JavaScript', name: 'script.js', before: 'const total = 0;', after: 'const total = 1;\n' },
  { language: 'Python', name: 'main.py', before: 'total = 0', after: 'total = 1\n' },
  { language: 'PostgreSQL', name: 'query.sql', before: 'SELECT 0;', after: 'SELECT 1;\n' },
  { language: 'TypeScript / React', name: 'App.tsx', before: 'export default () => null;', after: 'export default () => <p>été</p>;\n' }
]) {
  test(`${fixture.language} workspace waits for asynchronous file tabs and preserves its companion file`, async () => {
    const { solveWorkspace } = require('./app/adapters/code-workspace.cjs');
    const browser = await connectFixtureBrowser();
    let page;
    try {
      page = await browser.contexts()[0].newPage();
      await page.setContent(`
        <span class="code-identity__lang">${fixture.language}</span>
        <div role="tablist"><button role="tab" aria-selected="true" onclick="openFile(this)">${fixture.name}</button>
          <button role="tab" aria-selected="false" onclick="openFile(this)">config.json</button></div>
        <textarea class="input-textarea" oninput="files[active]=this.value"></textarea>
        <div wbDocsInstructions>Change le fichier principal, préserve config.json et les accents.</div>
        <button onclick="submitCode()">SOUMETTRE</button><section id="result"></section>
        <script>
          window.files=${JSON.stringify({ [fixture.name]:fixture.before, 'config.json':'{"label":"été"}' })};
          window.active=${JSON.stringify(fixture.name)};window.submitted=null;
          document.querySelector('textarea').value=files[active];
          function openFile(button){if(active===button.textContent)return;setTimeout(()=>{
            document.querySelectorAll('[role="tab"]').forEach(b=>b.setAttribute('aria-selected',String(b===button)));
            active=button.textContent;document.querySelector('textarea').value=files[active];
          },150);}
          function submitCode(){submitted={...files};document.querySelector('#result').innerHTML='<p>Exercice réussi !</p>';}
        </script>`);
      const report={steps:{}};
      const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page,report});
      vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
      await solveWorkspace(page,{},report,{
        readInstructions:()=>vm.runInContext('readExerciseInstructions(page,report)',context),
        request:async(_assistant,prompt,format)=>{
          assert.equal(format,'files');
          const data=JSON.parse(prompt);
          assert.equal(data.files.find(f=>f.name===fixture.name).content,fixture.before);
          assert.equal(data.files.find(f=>f.name==='config.json').content,'{"label":"été"}');
          return JSON.stringify({files:[{name:fixture.name,content:fixture.after}]});
        },
        insert:async(_p,content,options)=>{context.content=content;context.options=options;return vm.runInContext('insertAndMeasure(page,content,options)',context);},
        validate:()=>vm.runInContext('validateInterface(page,{kind:"code"})',context), backup:async()=>{}
      });
      assert.deepEqual(await page.evaluate(()=>submitted),{[fixture.name]:fixture.after,'config.json':'{"label":"été"}'});
      assert.equal(report.steps.codeWorkspace.success,true);
    } finally {await page?.close();await browser.close();}
  });
}

test('code validation ignores success text inside instructions and waits for the real result', async () => {
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.setContent(`<div class="code-wb__docs"><p>Exercice réussi !</p></div>
      <textarea>Exercice réussi !</textarea><div hidden><p>Exercice réussi !</p></div>
      <button onclick="submitCode()">SOUMETTRE</button><section id="result"></section>
      <script>function submitCode(){setTimeout(()=>document.querySelector('#result').innerHTML='<p>SyntaxError: Unexpected token</p>',350);}</script>`);
    const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page});
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
    await assert.rejects(vm.runInContext('validateInterface(page,{kind:"code"})',context),error=>error.code==='YQUEST_VALIDATION_FAILED'&&/SyntaxError/.test(error.details));
  }finally{await page?.close();await browser.close();}
});

test('code validation does not reuse an earlier success when the new submission fails', async () => {
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.setContent(`<button onclick="submitCode()">SOUMETTRE</button><section id="result"><p>Exercice réussi !</p></section>
      <script>function submitCode(){document.querySelector('button').textContent='Soumettre…';setTimeout(()=>document.querySelector('#result').innerHTML='<p>Erreur SQL : colonne absente</p>',350);}</script>`);
    const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page});
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
    await assert.rejects(vm.runInContext('validateInterface(page,{kind:"code"})',context),error=>error.code==='YQUEST_VALIDATION_FAILED'&&/colonne absente/.test(error.details));
  }finally{await page?.close();await browser.close();}
});

test('HTML/CSS workspace switches real editor tabs, preserves HTML and validates the exact CSS after correction', async () => {
  const { solveWorkspace } = require('./app/adapters/code-workspace.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <span class="code-identity__lang">HTML & CSS</span>
      <button onclick="openFile('index.html')">index.html</button><button onclick="openFile('style.css')">style.css</button>
      <textarea class="input-textarea" oninput="files[active]=this.value"></textarea>
      <div wbDocsInstructions>Change la couleur rouge en bleu dans style.css, préserve index.html.</div>
      <button onclick="submitCode()">SOUMETTRE</button><section id="result"></section>
      <script>
        window.files={'index.html':'<p>été</p>','style.css':'p{color:red}'};window.active='index.html';window.submissions=[];
        function openFile(name){active=name;document.querySelector('textarea').value=files[name];}openFile(active);
        function submitCode(){submissions.push({...files});document.querySelector('#result').innerHTML='';setTimeout(()=>{
          document.querySelector('#result').innerHTML=files['style.css']==='p{color:blue}'
            ?'<p>Exercice réussi</p>':'<p>1 test échoué</p><div class="pf-check--failed">Le sélecteur p et la couleur blue sont attendus.</div>';
        },100);}
      </script>`);
    const report={steps:{}};
    const context=vm.createContext({require,module:{},__dirname,URL,process,console,setTimeout,page,report});
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'),'utf8'),context);
    let requests=0;
    await solveWorkspace(page,{},report,{
      readInstructions:(p,r)=>{context.page=p;context.report=r;return vm.runInContext('readExerciseInstructions(page,report)',context);},
      request:async(_assistant,prompt)=>{requests++;if(requests===2)assert.match(prompt,/sélecteur p/);return JSON.stringify({files:[{name:'style.css',content:requests===1?'div{color:blue}':'p{color:blue}'}]});},
      insert:async(_p,content,options)=>{context.content=content;context.options=options;return vm.runInContext('insertAndMeasure(page,content,options)',context);},
      validate:async()=>vm.runInContext('validateInterface(page,{kind:"code"})',context),backup:async()=>{}
    });
    assert.equal(requests,2);
    assert.equal(report.steps.codeWorkspace.success,true);
    assert.deepEqual(await page.evaluate(()=>submissions),[
      {'index.html':'<p>été</p>','style.css':'div{color:blue}'},
      {'index.html':'<p>été</p>','style.css':'p{color:blue}'}
    ]);
  } finally {await page?.close();await browser.close();}
});

test('Go instructions expand documentation and await projected Consignes instead of reading the course', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <main>EDITOR TEXT MUST NOT BECOME INSTRUCTIONS</main>
      <span class="code-identity__lang">Go</span>
      <textarea class="input-textarea">package main\nfunc main() {}</textarea>
      <aside class="code-wb__docs">
        <button class="code-wb__docs-rail-expand" title="Déplier la documentation" onclick="this.hidden=true; document.querySelector('.code-wb__docs-body').style.display='block'">Déplier</button>
        <button title="Consignes" onclick="selectInstructions()">Consignes</button>
        <div class="code-wb__docs-body" style="display:none">
          <div wbDocsCourse>COURSE MUST NOT BECOME INSTRUCTIONS</div>
          <div wbDocsSolution hidden>SOLUTION MUST NOT BECOME INSTRUCTIONS</div>
        </div>
      </aside>
      <script>
        window.selections=0;
        function selectInstructions(){selections++;setTimeout(()=>{
          document.querySelector('[wbDocsCourse]').hidden=true;
          const instructions=document.createElement('div');instructions.setAttribute('wbDocsInstructions','');
          instructions.innerText='Mission\\nNouvelleCarte refuse les cartes invalides.\\nCe qui est vérifié\\nVoisins : haut, bas, gauche, droite.';
          document.querySelector('.code-wb__docs-body').append(instructions);
        },200);}
      </script>`);
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page, report: { steps: {} } });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const prompt = await vm.runInContext('extractInstructions(page,report)', context);
    assert.match(prompt, /NouvelleCarte refuse les cartes invalides/);
    assert.match(prompt, /Voisins : haut, bas, gauche, droite/);
    assert.match(prompt, /package main\nfunc main/);
    assert.doesNotMatch(prompt, /MUST NOT BECOME/);
    assert.equal(context.report.steps.instructions.expanded, true);
    assert.equal(context.report.steps.instructions.selector, '[wbDocsInstructions]:visible');
    assert.equal(await page.evaluate(() => selections), 1);
  } finally {
    await page?.close();
    await browser.close();
  }
});

test('startup discovers the replacement YQuest tab after a real locator closes with its old tab', async () => {
  const browser = await connectFixtureBrowser();
  let stale;
  let restored;
  try {
    const browserContext = browser.contexts()[0];
    stale = await browserContext.newPage();
    restored = await browserContext.newPage();
    for (const page of [stale, restored]) {
      await page.route('https://ynov.vimtails.fr/events/startup-fixture', route => route.fulfill({
        contentType: 'text/html', body: page === stale ? '<p>Restauration en cours</p>' : '<title>YQuest</title><a>YQUEST</a>'
      }));
    }
    await stale.goto('https://ynov.vimtails.fr/events/startup-fixture');
    let scans = 0;
    const closingPage = {
      isClosed: () => stale.isClosed(), url: () => stale.url(), title: () => stale.title(),
      getByRole: (role, options) => ({ isVisible: async () => {
        await stale.close();
        await restored.goto('https://ynov.vimtails.fr/events/startup-fixture');
        return stale.getByRole(role, options).isVisible();
      } })
    };
    const observed = {
      isConnected: () => browser.isConnected(),
      contexts: () => [{ pages: () => ++scans === 1 ? [closingPage] : [restored] }]
    };
    const diagnostics = {};
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, observed, diagnostics });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const found = await vm.runInContext('findYQuestPage(observed,{diagnostics})', context);
    assert.equal(found, restored);
    assert.equal(stale.isClosed(), true);
    assert.equal(scans, 2);
    assert.equal(diagnostics.closedPagesSkipped, 1);
    assert.match(diagnostics.lastTransientError, /Target page, context or browser has been closed/);
    assert.equal(browser.isConnected(), true);
  } finally {
    if (stale && !stale.isClosed()) await stale.close();
    await restored?.close();
    await browser.close();
  }
});

test('Git terminal commands wait for rendering, keep errors and validate the actual result', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <app-git-terminal><div class="gt"><input class="gt__input" aria-label="Commande du terminal"></div></app-git-terminal>
      <button id="verify" onclick="submit()">Vérifier</button><div id="result"></div>
      <script>
        window.executed=[];
        const input=document.querySelector('input');
        input.onkeydown=event=>{if(event.key!=='Enter')return;
          const command=input.value;input.disabled=true;
          setTimeout(()=>{
            executed.push(command);
            const line=document.createElement('div');line.className='gt__line gt__line--input';line.textContent=command;
            input.before(line);
            const output=document.createElement('div');output.className='gt__line'+(command==='git invalid'||command.startsWith('git switch')?' gt__line--err':'');
            output.textContent=command==='git invalid'?'unknown command':command.startsWith('git switch')?"Switched to branch 'main'":'ok';input.before(output);
            input.value='';input.disabled=false;
          },120);
        };
        function submit(){setTimeout(()=>document.querySelector('#result').innerHTML=executed.includes('git init')
          ? '<section class="gs-win">Exercice réussi</section>'
          : '<section class="gs-banner--fail">Il manque le dépôt Git.</section>',150);}
      </script>`);
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    await vm.runInContext('waitForNextState(page)', context);
    assert.equal(await vm.runInContext('isGitExercise(page)', context), true);
    const first = await vm.runInContext('runGitCommand(page, "ls")', context);
    assert.equal(first.success, true);
    const switched = await vm.runInContext('runGitCommand(page, "git switch main")', context);
    assert.equal(switched.success, true);
    assert.equal(switched.informationalStderr, true);
    await assert.rejects(vm.runInContext('validateInterface(page,{kind:"git"})', context),
      error => error.code === 'YQUEST_VALIDATION_FAILED' && /manque le dépôt/.test(error.message));
    const failed = await vm.runInContext('runGitCommand(page, "git invalid")', context);
    assert.equal(failed.success, false);
    assert.match(failed.output, /unknown command/);
    await page.locator('#result').evaluate(element => { element.innerHTML = ''; });
    const repaired = await vm.runInContext('runGitCommand(page, "git init")', context);
    assert.equal(repaired.success, true, 'Une ancienne erreur ne doit pas invalider une commande réussie');
    assert.equal((await vm.runInContext('validateInterface(page,{kind:"git"})', context)).accepted, true);
    assert.deepEqual(await page.evaluate(() => executed), ['ls', 'git switch main', 'git invalid', 'git init']);
  } finally {
    await page?.close();
    await browser.close();
  }
});

test('Git success dialog resumes the next exercise and recognizes its terminal after navigation', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.route('https://ynov.vimtails.fr/events/git-fixture/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: route.request().url().endsWith('/1')
        ? '<div class="gs-win"><p>Exercice réussi !</p><button onclick="location.href=\'/events/git-fixture/exercises/2\'">EXERCICE SUIVANT</button></div>'
        : '<app-git-terminal><input class="gt__input"></app-git-terminal><button>Vérifier</button>'
    }));
    await page.goto('https://ynov.vimtails.fr/events/git-fixture/exercises/1');
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const navigation = await vm.runInContext('continueCourse(page)', context);
    assert.equal(navigation.action, 'next_git_exercise');
    assert.match(page.url(), /\/exercises\/2$/);
    assert.equal(await vm.runInContext('isGitExercise(page)', context), true);
  } finally {
    await page?.close();
    await browser.close();
  }
});

test('Git edits are saved and reopened before commit, and a false save confirmation blocks commands', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <table class="gf"><tr><td><button class="gf__open" onclick="openFile('index.html')">index.html</button></td></tr>
        <tr><td><button class="gf__open" onclick="openFile('style.css')">style.css</button></td></tr></table>
      <nav class="gs-tabs"></nav>
      <header class="gs-filebar"><p class="gs-filebar__note">Enregistré.</p><button id="save" disabled onclick="saveFile()">Enregistrer Ctrl + S</button></header>
      <div class="gs-editor"><textarea class="input-textarea" oninput="dirty()"></textarea></div>
      <app-git-terminal><div class="gt"><input class="gt__input"></div></app-git-terminal>
      <button onclick="document.querySelector('#result').innerHTML=window.commits===1?'<section class=gs-win>Exercice réussi !</section>':'<section class=gs-banner--fail>Objectif manqué</section>';order.push('verify')">Vérifier</button>
      <button>Consignes</button><div class="code-wb__docs-body">Change les horaires dans index.html, enregistre puis fais un commit.</div>
      <div wbDocsCourse hidden><div class="gs-md">Utiliser git add puis git commit après Enregistrer.</div></div>
      <div id="result"></div>
      <script>
        window.files={'index.html':'<p>Café ☕</p>\\n\\n<p>de 8h à 18h.</p>\\n','style.css':'body { color: #123; }\\n'};
        window.order=[];window.commands=[];window.commits=0;window.failSave=false;let active=null;
        const editor=document.querySelector('textarea'), save=document.querySelector('#save'), note=document.querySelector('.gs-filebar__note');
        function openFile(name){active=name;editor.value=files[name]??'';save.disabled=true;note.innerText='Enregistré.';
          document.querySelector('.gs-tabs').innerHTML='<span class="gs-tab--file is-active"><button class="gs-tab__label">'+name+'</button><button class="gs-tab__close" onclick="closeFile()">Fermer</button></span>';}
        function closeFile(){active=null;editor.value='';document.querySelector('.gs-tabs').innerHTML='';}
        function dirty(){save.disabled=false;note.innerText='Non enregistré.';}
        function saveFile(){const name=active,value=editor.value;setTimeout(()=>{
          if(!failSave){const created=!(name in files);files[name]=value;if(created){const button=document.createElement('button');button.className='gf__open';button.textContent=name;button.onclick=()=>openFile(name);document.querySelector('.gf').appendChild(button);}}
          save.disabled=true;note.innerText='Enregistré.';order.push('save');},120);}
        const terminal=document.querySelector('.gt__input');
        terminal.onkeydown=event=>{if(event.key!=='Enter')return;const command=terminal.value;terminal.disabled=true;
          setTimeout(()=>{commands.push(command);order.push(command.startsWith('git add')?'add':'commit');
            if(command.startsWith('git commit'))commits++;
            if(command.startsWith('code '))openFile(JSON.parse(command.slice(5)));
            const line=document.createElement('p');line.className='gt__line gt__line--input';line.innerText=command;terminal.before(line);
            terminal.value='';terminal.disabled=false;},90);};
      </script>`);
    const backups = [];
    const testRequire = name => name === 'node:fs' ? { mkdirSync: () => {}, writeFileSync: (file, text) => backups.push({ file, text }) } : require(name);
    const context = vm.createContext({ require: testRequire, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    context.report = { steps: {} };
    vm.runInContext(`
      globalThis.editFrom='de 8h à 18h.';globalThis.editTo='de 7h30 à 19h.';
      requestAssistantSolution=async(assistant,prompt)=>{
        globalThis.snapshot=JSON.parse(prompt);
        return JSON.stringify({actions:[
          {type:'edit',path:'index.html',replacements:[{oldText:editFrom,newText:editTo}]},
          {type:'command',command:'git add index.html'},
          {type:'command',command:'git commit -m "fix(site): update opening hours"'}
        ]});
      };
    `, context);
    const result = await vm.runInContext('solveGitExercise(page,{},report)', context);
    assert.equal(result.success, true);
    assert.equal(result.fileEdits[0].saved, true);
    assert.equal(result.fileEdits[0].insertion.contentMatches, true);
    assert.equal(context.snapshot.files.length, 2);
    const original = context.snapshot.files.find(file => file.path === 'index.html').content;
    assert.ok(original.includes('\n\n') && original.includes('Café ☕'));
    assert.equal(JSON.parse(backups[0].text).content, original);
    assert.equal(await page.evaluate(() => files['index.html']), original.replace('8h à 18h', '7h30 à 19h'));
    assert.deepEqual(await page.evaluate(() => order), ['save', 'add', 'commit', 'verify']);

    await page.evaluate(() => { window.order=[];window.commands=[];window.failSave=true;document.querySelector('#result').innerHTML=''; });
    context.report = { steps: {} };
    vm.runInContext("editFrom='de 7h30 à 19h.';editTo='de 8h30 à 19h.';", context);
    await assert.rejects(vm.runInContext('solveGitExercise(page,{},report)', context), /Enregistrement Git non confirmé/);
    assert.deepEqual(await page.evaluate(() => commands), []);
    assert.equal(context.report.steps.git.success, false);

    await page.evaluate(() => { window.failSave=false;window.commands=[]; });
    context.newFile = { type: 'edit', path: 'notes.txt', before: '', content: 'été\n' };
    context.creationReport = {};
    const created = await vm.runInContext('editGitFile(page,newFile,creationReport)', context);
    assert.equal(created.saved, true);
    assert.equal(await page.evaluate(() => files['notes.txt']), 'été\n');
    assert.deepEqual(await page.evaluate(() => commands), ['code "notes.txt"']);
  } finally {
    await page?.close();
    await browser.close();
  }
});

// Lancement explicite : node --test script.integration.test.js
// Onglet temporaire uniquement ; aucune réponse ou progression réelle modifiée.
test('stacked level and module notifications close sequentially without navigating', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    await page.setContent(`
      <button onclick="window.actions.push('wrong-continue')">Continuer</button>
      <div role="dialog" class="dlg-dialog mc" style="position:fixed;inset:0;background:#ddd">
        <h2>Module terminé</h2>
        <button onclick="window.actions.push('module');setTimeout(()=>this.parentElement.remove(),150)">Continuer</button>
      </div>
      <div class="rank-promo" style="position:fixed;inset:0;background:#eee">
        <div class="rank-promo__card"><h2>Niveau +1</h2><p>Novice — Niveau 3</p>
          <button onclick="window.actions.push('level');setTimeout(()=>this.closest('.rank-promo').remove(),150)">Continuer</button>
        </div>
      </div>
      <script>window.actions=[];</script>
    `);
    const url = page.url();
    await vm.runInContext('waitForNextState(page)', context);
    const first = await vm.runInContext('dismissProgressNotification(page)', context);
    assert.equal(first.action, 'dismiss_level_up');
    assert.equal(await page.locator('.rank-promo__card').count(), 0, 'La fermeture est attendue avant de continuer');
    assert.equal(await page.locator('.dlg-dialog.mc').isVisible(), true);

    const second = await vm.runInContext('continueCourse(page)', context);
    assert.equal(second.action, 'dismiss_module_completion');
    assert.equal(await page.locator('.dlg-dialog.mc').count(), 0);
    assert.equal(page.url(), url);
    const absent = await vm.runInContext('dismissProgressNotification(page)', context);
    assert.equal(absent.clicked, false);
    assert.deepEqual(await page.evaluate(() => window.actions), ['level', 'module']);

    // La montée de niveau doit réveiller la boucle même sans éditeur ni bilan.
    await page.setContent('<div class="rank-promo__card"><p>Niveau +1</p></div>');
    await vm.runInContext('waitForNextState(page)', context);
  } finally {
    if (page) await page.close();
    await browser.close();
  }
});

test('a rejected browser submission receives diagnostic feedback and a verified incremental correction', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    // Les sauvegardes sont capturées en mémoire ; aucune réponse réelle n'est soumise.
    const writes = [];
    const testRequire = name => name === 'node:fs'
      ? { mkdirSync: () => {}, writeFileSync: (file, data) => writes.push({ file, data }) }
      : require(name);
    const context = vm.createContext({ require: testRequire, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    await page.setContent(`
      <textarea class="input-textarea"></textarea>
      <button onclick="
        window.submissions++;
        const ok = document.querySelector('textarea').value.includes('println(1)');
        document.querySelector('#results').innerHTML = ok
          ? 'Exercice validé : toutes les vérifications passent. 100/100'
          : '<p>1 vérification(s) en échec sur 1.</p><div class=pf-check--failed>main.go:95:40: cannot use nouveauCout (variable of type int) as float64 value in argument to viz.EnqueueCost</div>';
      ">SOUMETTRE</button>
      <div id="results"></div><script>window.submissions=0;</script>
    `);
    context.original = 'package main\n\nfunc main() {}\n';
    await page.locator('textarea').fill(context.original);
    context.report = { steps: {} };
    context.prompts = [];
    vm.runInContext(`requestAssistantSolution = async (assistant, prompt) => {
      prompts.push(prompt);
      return 'package main\\n\\nfunc main() { println(1) }\\n';
    };`, context);
    const result = await vm.runInContext("validateWithCorrections(page, {}, 'Consigne de test', original, report)", context);
    assert.equal(result.accepted, true);
    assert.equal(await page.evaluate(() => window.submissions), 2);
    assert.equal(context.prompts.length, 1);
    assert.match(context.prompts[0], /cannot use nouveauCout.*float64.*viz.EnqueueCost/);
    assert.equal(context.report.steps.corrections[0].insertion.contentMatches, true);
    assert.ok(context.report.steps.corrections[0].insertion.charactersInserted < context.original.length);
    assert.equal(writes.length, 1);
    assert.equal(JSON.parse(writes[0].data).source, context.original);
  } finally {
    if (page) await page.close();
    await browser.close();
  }
});

test('lesson map places all marks on a tall canvas before submitting the justification', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    await page.setContent(`
      <div style="height:500px">Cours : comparer des algorithmes</div>
      <li class="lv-block" id="test-map">
        <button class="lv-block__head" aria-expanded="true">Bloc</button>
        <h2 class="lv-block__title">Carte de comparaison</h2>
        <div class="lv-posmap">
          <div class="lv-posmap__mark-chip" data-label="A"><span>A</span></div>
          <div class="lv-posmap__mark-chip" data-label="B"><span>B</span></div>
          <div class="lv-posmap__axis-y-label">Garantie</div>
          <div class="lv-posmap__axis-y-tip--high">Moins coûteux</div>
          <svg class="lv-posmap__canvas" viewBox="0 0 100 100" preserveAspectRatio="none"
            style="display:block;width:700px;height:1100px;background:#ddd"></svg>
          <div class="lv-posmap__axis-y-tip--low">Aucune</div>
          <div class="lv-posmap__axis-x"><span>Peu</span><span class="lv-posmap__axis-x-label">Cases explorées</span><span>Beaucoup</span></div>
          <input type="text" style="display:none" value="Ne pas modifier">
          <label>Justification (min. 10 mots)<textarea></textarea></label>
        </div>
        <button id="submit" disabled onclick="document.querySelector('.lv-block').classList.add('lv-block--correct')">Valider</button>
      </li>
      <script>
        let active=null; const placements={}; window.placementOrder=[];
        const canvas=document.querySelector('svg'), submit=document.querySelector('#submit'), area=document.querySelector('textarea');
        function check(){submit.disabled=Object.keys(placements).length!==2 || area.value.trim().split(/\\s+/).length<10;}
        area.addEventListener('input',check);
        document.addEventListener('pointerdown',event=>{const chip=event.target.closest('.lv-posmap__mark-chip');if(chip){event.preventDefault();active=chip.dataset.label;}});
        document.addEventListener('pointerup',event=>{
          if(!active)return; const rect=canvas.getBoundingClientRect();
          const x=(event.clientX-rect.left)/rect.width*100, y=(event.clientY-rect.top)/rect.height*100;
          if(x>=0&&x<=100&&y>=0&&y<=100){
            placements[active]={x,y:100-y}; window.placementOrder.push(active);
            const group=document.createElementNS('http://www.w3.org/2000/svg','g');group.setAttribute('class','lv-posmap__placed');
            group.innerHTML='<circle cx="'+x+'" cy="'+y+'" r="3"/><text x="'+x+'" y="'+y+'">'+active+'</text>';
            canvas.append(group);
          }active=null;check();
        });
        window.placements=placements;
      </script>
    `);
    vm.runInContext(`requestAssistantSolution = async (assistant, prompt) => {
      globalThis.controlsSent = JSON.parse(prompt).controls;
      return JSON.stringify({answers:[
        {index:3,value:{x:25,y:85}}, {index:2,value:{x:80,y:15}},
        {index:1,value:'Voici une justification assez longue pour expliquer correctement les placements des deux marques.'}
      ]});
    };`, context);
    const result = await vm.runInContext('solveLessonBlock(page,{})', context);
    assert.equal(result.success, true);
    assert.equal(result.answers, 3);
    assert.equal(context.controlsSent[0].minWords, 10);
    assert.deepEqual(Array.from(context.controlsSent, control => control.index), [1, 2, 3]);
    assert.equal(context.controlsSent[1].axes.y.high, 'Moins coûteux');
    assert.deepEqual(await page.evaluate(() => window.placementOrder), ['B', 'A']);
    const positions = await page.evaluate(() => window.placements);
    assert.ok(Math.abs(positions.B.x - 25) < 0.3 && Math.abs(positions.B.y - 85) < 0.3);
    assert.ok(Math.abs(positions.A.x - 80) < 0.3 && Math.abs(positions.A.y - 15) < 0.3);
    assert.equal(await page.locator('input').inputValue(), 'Ne pas modifier');
  } finally {
    if (page) await page.close();
    await browser.close();
  }
});

test('a new course starts through its Commencer button and reloads the first exercise', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.route('https://yquest.test/**', async route => {
      const overview = new URL(route.request().url()).pathname === '/events/go';
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: overview
        ? '<h1>MODULES DU PARCOURS</h1><p>MA PROGRESSION 0 %</p><button class="ed-next-cta" onclick="location.href=\'/events/go/exercises/1\'">Commencer</button>'
        : '<h1>Premier Cri</h1><button>Commencer l’exercice</button>' });
    });
    await page.goto('https://yquest.test/events/go');
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    const result = await vm.runInContext('continueCourse(page)', context);
    assert.equal(result.action, 'start_course');
    assert.equal(page.url(), 'https://yquest.test/events/go/exercises/1');
    assert.equal(await page.locator('h1').innerText(), 'Premier Cri');
  } finally {
    if (page) await page.close();
    await browser.close();
  }
});

test('quiz waits for delayed question rendering and delayed answer selection', async () => {
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.setContent(`
      <button class="qz-step" onclick="later(0)">Question 1</button>
      <button class="qz-step" onclick="later(1)">Question 2</button>
      <article class="qz-card"></article>
      <script>
        let question=0; const selections=[[false,false],[false,false,false]]; window.submitted=0;
        function later(next){setTimeout(()=>{question=next;render();},120);}
        function select(choice){
          const q=question;
          setTimeout(()=>{if(q===0)selections[q]=[false,false];selections[q][choice]=!selections[q][choice];render();},90);
        }
        function submit(){window.submitted++;setTimeout(()=>{document.body.innerHTML=
          selections[0][1]&&selections[1][0]&&selections[1][2]&&!selections[1][1]
          ? '<div class="qz-result">RÉSULTATS DU QUIZ 100%</div>'
          : '<div class="qz-result">RÉSULTATS DU QUIZ 0%</div>';},350);}
        function render(){
          document.querySelectorAll('.qz-step').forEach((step,i)=>{step.removeAttribute('aria-current');if(i===question)step.setAttribute('aria-current','step');});
          const panel=document.querySelector('.qz-card');panel.setAttribute('aria-label','Question '+(question+1)+' sur 2');
          panel.innerHTML='<div class="qz-question">'+(question===0?'Question Alpha':'Question Beta')+'</div><p>Comparer les résultats obtenus</p>'+selections[question].map((checked,i)=>
            '<button class="qz-choice" role="'+(question===0?'radio':'checkbox')+'" aria-checked="'+checked+'" onclick="select('+i+')">Choix '+question+' '+i+'</button>'
          ).join('')+(question===1?'<button onclick="submit()">Envoyer mes réponses</button>':'');
        }
        render();
      </script>
    `);
    const context = vm.createContext({ require, module: {}, __dirname, URL, process, console, setTimeout, page });
    vm.runInContext(fs.readFileSync(require.resolve('./script.js'), 'utf8'), context);
    vm.runInContext(`requestAssistantSolution=async(assistant,prompt)=>{
      globalThis.sent=JSON.parse(prompt);
      return JSON.stringify({answers:[{index:1,value:true},{index:2,value:true},{index:3,value:false},{index:4,value:true}]});
    };`, context);
    const result = await vm.runInContext('solveQuiz(page,{})', context);
    assert.deepEqual(Array.from(context.sent.questions, question => question.text), ['Question Alpha', 'Question Beta']);
    assert.deepEqual(Array.from(context.sent.controls, control => control.label), ['Choix 0 0', 'Choix 0 1', 'Choix 1 0', 'Choix 1 1', 'Choix 1 2']);
    assert.equal(result.scorePercent, 100);
    assert.equal(await page.evaluate(() => window.submitted), 1);
  } finally {
    if (page) await page.close();
    await browser.close();
  }
});

test('Studio starts timed catalogue runs for all three providers and routes controls to the followed session', async () => {
  const browser = await connectFixtureBrowser();
  try {
    const page = await browser.contexts()[0].newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://studio.test/**', route => {
      const file = new URL(route.request().url()).pathname;
      const asset = file === '/app.js' ? 'app.js' : file === '/styles.css' ? 'styles.css' : 'index.html';
      return route.fulfill({
        contentType: asset.endsWith('.js') ? 'text/javascript' : asset.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8',
        body: fs.readFileSync('app/renderer/' + asset, 'utf8')
      });
    });
    const settings = require('./app/settings.cjs').DEFAULTS;
    await page.addInitScript(settings => {
      let onChange;
      const sessions = [];
      window.calls = [];
      window.comet = {
        bootstrap: async () => ({ settings, adapters: [], version: 'test', platform: 'win32', history: [], busy: false }),
        saveSettings: async config => config,
        onUpdate: () => {},
        onChange: listener => { onChange = listener; },
        history: async () => [],
        start: async (adapterId, config) => {
          calls.push({ adapterId, config });
          const session = {
            id: adapterId + '-session', name: adapterId, adapterId, status: 'running',
            startedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + config.durationMinutes * 60000).toISOString()
          };
          sessions.push(session);
          onChange({ session, sessions, busy: true });
          return session;
        },
        command: async (action, {sessionId}) => {
          calls.push({ action, sessionId });
          const session = sessions.find(row => row.id === sessionId);
          session.status = action === 'stop' ? 'cancelled' : 'paused';
          onChange({ session, sessions, busy: true });
        }
      };
    }, settings);
    await page.goto('https://studio.test/');
    await page.locator('#adapter').selectOption('voltaire');
    await page.locator('#limit').selectOption('duration');
    await page.locator('#duration-minutes').fill('180');
    await page.locator('#start').click();
    await page.locator('#adapter').selectOption('seven');
    await page.locator('#duration-minutes').fill('60');
    await page.locator('#start').click();
    await page.locator('#adapter').selectOption('yquest');
    await page.locator('#duration-minutes').fill('45');
    await page.locator('#start').click();
    await page.locator('#view-session').selectOption('voltaire-session');
    await page.locator('#pause').click();
    await page.locator('#view-session').selectOption('seven-session');
    await page.locator('#stop').click();
    const calls = await page.evaluate(() => window.calls);
    assert.deepEqual(calls.map(call => call.config
      ? [call.adapterId, call.config.startMode, call.config.durationMinutes]
      : [call.action, call.sessionId]), [
      ['voltaire', 'all', 180], ['seven', 'all', 60], ['yquest', 'all', 45], ['pause', 'voltaire-session'], ['stop', 'seven-session']
    ]);
    assert.match(await page.locator('#view-session option[value="voltaire-session"]').textContent(), /En pause/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Voltaire places cards using the headings above unlabelled drop zones', async () => {
  const { runLearningLoop } = require('./app/adapters/learning.cjs');
  const browser = await connectFixtureBrowser();
  let page;
  try {
    page = await browser.contexts()[0].newPage();
    await page.goto('https://exercices.projet-voltaire.fr/exercice');
    await page.setContent(`<style>.columns{display:flex;gap:24px}.zone{width:200px;height:110px;border:1px dashed}</style>
      <p>Cliquer / Déposer</p><p>Classer ces noms selon leur nombre</p>
      <div id="bank"><button tabindex="0">Arbres</button><button tabindex="0">Chance</button></div>
      <div class="columns"><section><div>Noms au <b>pluriel</b></div><div class="zone" id="plural"></div></section>
        <section><div>Noms au <b>singulier</b></div><div class="zone" id="singular"></div></section></div>
      <button id="submit" disabled>Valider</button><script>
      const bank = document.querySelector('#bank'), submit = document.querySelector('#submit');
      const exercise = { id: 20, type:'drag_and_drop', columns:[
        {instruction:'Noms au singulier', words:['Chance']}, {instruction:'Noms au pluriel', words:['Arbres']}
      ]};
      let selected;
      bank.querySelectorAll('button').forEach(button => button.onclick = () => { selected = button; });
      const root = document.createElement('div'); root.tabIndex = 0;
      root.__reactFiber$board = {memoizedProps:{exercise},return:null};
      document.body.append(root);
      for (const zone of document.querySelectorAll('.zone')) zone.onclick = () => {
        if (selected) zone.append(selected);
        selected = null;
        submit.disabled = bank.childElementCount > 0;
      };
      submit.onclick = () => {
        window.placed = [...document.querySelectorAll('.zone')].map(zone => zone.textContent);
        document.body.innerHTML = '<button>Suivant</button>';
      };
      </script>`);
    const report = { exercisesCompleted: 0, actions: [] };
    await runLearningLoop(page, 'voltaire', { maxUnits:1 }, report, { wait:async () => {}, timeoutMs:2500 });
    assert.deepEqual(await page.evaluate(() => window.placed), ['Arbres', 'Chance']);
    assert.equal(report.exercisesCompleted, 1);
  } finally { await page?.close(); await browser.close(); }
});

test('7Speaking activates a background study command once without clicking through an overlay', async () => {
  const { applyLearningAction } = require('./app/adapters/learning-page.cjs');
  const browser = await connectFixtureBrowser();
  let tab;
  try {
    tab = await browser.contexts()[0].newPage();
    await tab.goto('https://user.7speaking.com/document/11622');
    await tab.setContent('<button id="open" onclick="window.activations++">Test de compréhension</button>');
    await tab.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
      window.activations = 0;
    });
    const target = { type:'click', selector:'#open', index:0, text:'Test de compréhension' };
    await applyLearningAction(tab, target, { activateInBackground:true });
    assert.equal(await tab.evaluate(() => window.activations), 1);
    await tab.evaluate(() => {
      const overlay = document.createElement('div');
      overlay.style = 'position:fixed;inset:0;background:#111';
      document.body.append(overlay);
    });
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error('Overlay toujours visible')), 350);
    try {
      await assert.rejects(applyLearningAction(tab, target, { activateInBackground:true, checkpoint:async()=>stop.signal.throwIfAborted() }), /Overlay toujours visible/);
    } finally { clearTimeout(timer); }
    assert.equal(await tab.evaluate(() => window.activations), 1);
  } finally { await tab?.close(); await browser.close(); }
});

test('Voltaire recognizes Courriel from the send control when its text is not focusable', async () => {
  const {readLearningPage,applyLearningAction}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent('<p>Ce courriel professionnel va être envoyé.</p><article>Bonjour à tous.</article><button onclick="this.dataset.sent=1">ENVOYER (IL N’Y A PAS DE FAUTE)</button>');
    await page.evaluate(()=>{
      document.querySelector('button').__reactFiber$fixture={memoizedProps:{exercise:{
        id:101,type:'click_on_email',hasMistake:false,emailContent:{body:[{text:'Bonjour à tous.'}]}
      }}};
    });
    const plan=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.equal(plan.actions[0].emailTarget,'send');
    await applyLearningAction(page,plan.actions[0]);
    assert.equal(await page.locator('button').getAttribute('data-sent'),'1');
  } finally {await page?.close();await browser.close();}
});

test('Voltaire resolves the reported plurals board with split headings before React exercise data arrives', async () => {
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<style>.columns{display:flex;gap:12px}.zone{width:210px;height:110px;border:1px dashed}</style>
    <h2>Cliquer / Déposer</h2><p>Classer les mots selon leur pluriel</p>
    <div id="bank"><span tabindex="0">Soupirail</span> <span tabindex="0">Épouvantail</span> <span tabindex="0">Vantail</span> <span tabindex="0">Corail</span></div>
    <div class="columns"><section><div><span>Pluriel en </span><b>–aux</b></div><div class="zone" id="aux"></div></section>
    <section><div><span>Pluriel en </span><b>–ails</b></div><div class="zone" id="ails"></div></section></div>
    <button id="submit" disabled>Valider</button><script>
    let selected;
    const bank=document.querySelector('#bank'),submit=document.querySelector('#submit');
    bank.querySelectorAll('span').forEach(e=>e.onclick=()=>selected=e);
    document.querySelectorAll('.zone').forEach(z=>z.onclick=()=>{if(selected)z.append(selected);selected=null;submit.disabled=!!bank.querySelector('span')});
    submit.onclick=()=>{window.placed=[...document.querySelectorAll('.zone')].map(e=>[...e.children].map(c=>c.textContent));document.body.innerHTML='<button>Suivant</button>';};
    </script>`);
    const report={actions:[],exercisesCompleted:0};
    await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{},timeoutMs:2500});
    assert.deepEqual(await page.evaluate(()=>window.placed), [['Soupirail','Vantail','Corail'],['Épouvantail']]);
    assert.equal(report.answersConfirmed,1);
  } finally {await page?.close();await browser.close();}
});

test('Voltaire resolves the reported singular and plural board without exercise data', async () => {
  const {readLearningPage}=require('./app/adapters/learning-page.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent('<style>section{width:230px} .zone{height:85px}</style><h2>Cliquer / Déposer</h2><p>Classer ces noms selon leur nombre</p><div id="bank"><button>Bateaux</button><button>Personnes</button><button>Retrouvailles</button><button>Chance</button></div><section><div>Noms au <b>singulier</b></div><div class="zone"></div></section><section><div>Noms au <b>pluriel</b></div><div class="zone"></div></section><button disabled>Valider</button>');
    const plan=await page.evaluate(readLearningPage,{provider:'voltaire'});
    assert.equal(plan.actions[0].text,'Chance');
    assert.equal(plan.actions[1].tableauColumn,'noms au singulier');
  } finally {await page?.close();await browser.close();}
});

test('Voltaire Campus classifies the displayed subset when headings and drop zones are in separate rows', async () => {
  const {runLearningLoop}=require('./app/adapters/learning.cjs');
  const browser=await connectFixtureBrowser();let page;
  try {
    page=await browser.contexts()[0].newPage();
    await page.goto('https://apprentissage.appli3.projet-voltaire.fr/exercice');
    await page.setContent(`<style>.row{display:flex;gap:12px}.row>div{width:205px}.zone{height:110px;border:1px dashed}.copy{position:absolute;pointer-events:none;color:transparent}</style>
    <h2>Cliquer / Déposer</h2><p>Classer les noms selon leur pluriel</p>
    <div id="bank"><button>Réseau</button><button>Restau</button><button>Enjeu</button><button>Rideau</button><span tabindex="0" class="copy">Réseau</span></div>
    <div class="row"><div><span>Pluriel en </span><b>–S</b></div><div><span>Pluriel en </span><b>–X</b></div></div>
    <div class="row"><div class="zone"></div><div class="zone"></div></div><button id="submit" disabled>Valider</button>
    <script>
    const ex={id:960,type:'drag_and_drop',displayCount:4,columns:[
      {instruction:'Pluriel en <B>–S</B>',words:['Pneu','Bleu','Restau']},
      {instruction:'Pluriel en <B>–X</B>',words:['Château','Rideau','Réseau','Enjeu','Jeu']}
    ]};
    let selected;const bank=document.querySelector('#bank'),submit=document.querySelector('#submit');
    bank.querySelectorAll('button').forEach(e=>{
      e.onclick=()=>selected=e;e.__reactFiber$board={memoizedProps:{exercise:ex}};
      e.__reactProps$board={onClick:e.onclick};
    });
    document.querySelectorAll('.zone').forEach(z=>z.onclick=()=>{if(selected){const placeholder=document.createElement('span');placeholder.tabIndex=0;placeholder.textContent=selected.textContent;bank.insertBefore(placeholder,selected);z.append(selected);}selected=null;submit.disabled=!!bank.querySelector('button')});
    submit.onclick=()=>{window.placed=[...document.querySelectorAll('.zone')].map(e=>[...e.children].map(c=>c.textContent));document.body.innerHTML='<button>Suivant</button>';};
    </script>`);
    const report={actions:[],exercisesCompleted:0};
    await runLearningLoop(page,'voltaire',{maxUnits:1},report,{wait:async()=>{},timeoutMs:2500});
    assert.deepEqual(await page.evaluate(()=>window.placed), [['Restau'],['Rideau','Réseau','Enjeu']]);
    assert.equal(report.answersConfirmed,1);
  } finally {await page?.close();await browser.close();}
});
