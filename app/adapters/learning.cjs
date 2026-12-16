'use strict';
const { chromium } = require('playwright');
const { openBackgroundPage } = require('../background-page.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { ensureCometRunning } = require('../../startup');
const { normalizeCDPUrl } = require('../connection.cjs');
const { isCancellation } = require('../control.cjs');
const { readLearningPage, fetchSevenQuiz, applyLearningAction, isUnsentLearningAction } = require('./learning-page.cjs');
const {ensureAuthenticated,trustedUrl}=require('../authentication.cjs');
const {readLearningNavigation,prepareLearningNavigation}=require('./learning-navigation.cjs');
const SITES = Object.freeze({
  seven: { name:'7Speaking', host:'user.7speaking.com', home:'https://user.7speaking.com/home' },
  voltaire: { name:'Projet Voltaire', host:'projet-voltaire.fr', home:'https://compte.groupe-voltaire.fr/' }
});
function matchesSite(url, provider) {
  try { const u=new URL(url); return u.protocol==='https:' && !u.username&&!u.password&&(provider==='seven' ? u.hostname===SITES.seven.host : u.hostname==='compte.groupe-voltaire.fr'||u.hostname==='projet-voltaire.fr'||u.hostname.endsWith('.projet-voltaire.fr')); } catch { return false; }
}
function readConfirmation() {
  const selector='button, [data-testid="button"], [role="button"]';
  const matches=[...document.querySelectorAll(selector)].map((el,index)=>({el,index})).filter(x=>x.el.getClientRects().length&&!x.el.matches(':disabled,[aria-disabled="true"]')&&/^valider$/i.test((x.el.innerText||'').trim()));
  if(matches.length!==1)return null;
  return {type:'click',selector,index:matches[0].index,text:matches[0].el.innerText.trim()};
}
async function runLearningLoop(page, provider, options, report, dependencies={}) {
  let assessmentInProgress = false;
  const checkpoint=options.checkpoint||async function(){options.signal?.throwIfAborted();};
  const pause=dependencies.wait||((ms)=>delay(ms,undefined,{signal:options.signal}));
  const read=dependencies.read||(async quiz=>{
    try {
      const { timedAssessment, module } = report.navigation || {};
      if (provider === 'voltaire' && assessmentInProgress && timedAssessment === 'initial-assessment' &&
          module?.name && /\/selection-module(?:\/|$)/.test(new URL(page.url()).pathname)) {
        const catalog = await page.evaluate(readLearningNavigation, {provider, includeValidation:true});
        const section = catalog.modules?.filter(item => item.section === module.name) || [];
        if (section.some(item => ['ready', 'completed'].includes(item.status)) &&
            !section.some(item => item.assessmentType === 'initial-assessment')) {
          return {kind:'done', key:'initial-assessment-completed:' + module.name};
        }
      }
      return await page.evaluate(readLearningPage, {
        provider, quiz, timedAssessment, assessmentInProgress
      });
    } catch (error) {
      if (!/Execution context was destroyed|Cannot find context with specified id|because of a navigation/i.test(error.message)) throw error;
      return { kind:'waiting', message:'Chargement de la page après la navigation.' };
    }
  });
  const apply=dependencies.apply||((action)=>applyLearningAction(page,action,{checkpoint,activateInBackground:true}));
  const fetchQuiz=dependencies.fetchQuiz||(id=>page.evaluate(fetchSevenQuiz,id));
  const cache=new Map(); const attempted=new Set();
  const max=options.maxUnits??1; const min=options.settings?.learningDelayMin??1000, maxDelay=options.settings?.learningDelayMax??2000;
  let pending=null, lastProgress=Date.now(), observed=null, levelSummarySeen=false;
  let transitions=0;
  let recoveredAt=-1;
  let stalledFeedback;
  let recoveredSession = false;
  let lastSevenActivity;
  const timeout=dependencies.timeoutMs??30000;
  const currentModule=()=>{
    const previous=report.levelNavigation?.module ?? report.navigation?.module;
    if(previous)return previous;
    const title=report.levelNavigation?.selected ?? report.navigation?.selected;
    const names=title?.split(/\s+[—–-]\s+/);
    return names?{title,name:names.at(-1),section:names.length>1?names[0]:''}:null;
  };
  const reopenLevel=dependencies.reopenLevel||(!dependencies.read&&provider==='voltaire' ? async()=>{
    if (report.navigation?.assessment || report.navigation?.timedAssessment || /\/evaluation(?:\/|$)/.test(new URL(page.url()).pathname)) {
      throw new Error('Transition de l’évaluation non confirmée. Reprenez la tentative en cours dans Comet.');
    }
    const resumeModule=currentModule();
    if (!resumeModule) throw new Error('Le module en cours ne peut pas être identifié. Choisissez-le dans Orbilume.');
    await checkpoint();
    const response=await page.goto(SITES.voltaire.home,{waitUntil:'domcontentloaded',timeout:20000});
    if(response?.status()===429)throw new Error('Limite de requêtes du site atteinte (HTTP 429). Session arrêtée sans nouvelle tentative.');
    await options.reauthenticate?.();
    await prepareLearningNavigation(page,provider,{...options,resumeModule,checkpoint},report.levelNavigation={});
  } : null);
  const closeAtNavigationStop=()=>{
    if(report.levelNavigation?.status!=='paused')return false;
    const {reason,message}=report.levelNavigation;
    report.stoppedAtTransition=true;
    report.stopReason=reason;
    report.stopMessage=message;
    report.siteCompleted=reason==='module-completed';
    options.onProgress?.({phase:'navigation',message,exercisesCompleted:report.exercisesCompleted});
    return true;
  };
  learning: for(;;) {
    await checkpoint();
    if(!dependencies.read&&!matchesSite(page.url(),provider))throw new Error('La page a quitté le site sélectionné. Session arrêtée.');
    let quizId;try{quizId=new URL(page.url()).pathname.match(/^\/(?:document|quiz\/news)\/(\d+)/)?.[1];}catch{}
    if (provider === 'seven' && quizId) lastSevenActivity = page.url();
    let state=await read(cache.get(quizId)||null);
    if (state.kind === 'unsupported' && options.skipUnsupported && !pending) {
      return { status: 'skipped', reason: state.message };
    }
    if (state.kind === 'blocked' && state.key?.endsWith(':session-expired') && !pending && !recoveredSession) {
      if (provider === 'voltaire' && currentModule() && reopenLevel && !report.navigation?.assessment &&
          !report.navigation?.timedAssessment && !/^\/evaluation(?:\/|$)/.test(new URL(page.url()).pathname)) {
        recoveredSession = true;
        await reopenLevel();
        if (closeAtNavigationStop()) return;
      } else if (provider === 'seven' && lastSevenActivity && options.reauthenticate) {
        recoveredSession = true;
        await options.reauthenticate();
        await checkpoint();
        if (page.url() !== lastSevenActivity) {
          const response=await page.goto(lastSevenActivity,{waitUntil:'domcontentloaded',timeout:20000});
          if(response?.status()===429)throw new Error('Limite de requêtes du site atteinte (HTTP 429).');
        }
      }
      if (recoveredSession) {
        cache.clear(); attempted.clear(); observed = null; lastProgress = Date.now();
        continue;
      }
    }
    if(state.kind==='blocked'||state.kind==='unsupported')throw new Error(state.message);
    if(state.kind==='quiz-data'){
      if(cache.has(state.quizId))throw new Error('Le quiz chargé ne correspond pas à la question affichée.');
      await checkpoint();cache.set(state.quizId,await fetchQuiz(state.quizId));lastProgress=Date.now();continue;
    }
    if(state.kind!=='waiting'){
      const identity=state.kind+':'+state.key;
      // Voltaire can present the same exercise again after another question or
      // correction. Deduplication belongs to the current phase, not the session.
      if(observed!==identity){attempted.clear();observed=identity;}
      if(state.levelCompleted&&!levelSummarySeen){
        levelSummarySeen=true;report.levelsCompleted=(report.levelsCompleted||0)+1;
        report.actions.push({type:'level-completed',number:report.levelsCompleted});
        options.onProgress?.({phase:'navigation',message:'Niveau Voltaire réussi.',exercisesCompleted:report.exercisesCompleted});
      }else if(!state.levelCompleted)levelSummarySeen=false;
    }
    if(pending&&state.kind!=='waiting'&&(state.key!==pending.key||state.kind!=='answer')){
      report.exercisesCompleted++;report.answersConfirmed=report.exercisesCompleted;
      stalledFeedback=undefined;
      report.actions.push({type:'answer-confirmed',number:report.exercisesCompleted});
      options.onProgress?.({phase:'validation',message:'Réponse prise en compte par le site.',exercisesCompleted:report.exercisesCompleted});
      pending=null;lastProgress=Date.now();
      if(state.kind==='done')report.siteCompleted=true;
      if(report.exercisesCompleted>=max)return;
    }
    if(state.kind==='done'){report.siteCompleted=true;return;}
    if(pending){
      // Some Voltaire exercises enable Valider only after the word is selected.
      // Send it at most once, never retry a submission after a timeout.
      if(provider==='voltaire'&&!pending.validated&&!dependencies.read&&state.key===pending.key&&state.kind==='answer'){
        const confirmation=await page.evaluate(readConfirmation);
        if(confirmation){await checkpoint();pending.validated=true;await apply(confirmation);}
      }
      if(Date.now()-lastProgress>timeout)throw new Error('Réponse envoyée, mais sa prise en compte n’est pas confirmée. Elle n’est pas renvoyée.');
      await pause(250);continue;
    }
    if(state.kind==='waiting'){
      if (Date.now() - lastProgress > timeout) {
        const message = state.message || 'Exercice non reconnu ou données non disponibles. Aucune réponse envoyée.';
        if (options.skipUnsupported) return { status: 'skipped', reason: message };
        throw new Error(message);
      }
      await pause(250);continue;
    }
    if(state.kind==='action'&&options.settings?.learningAutoNext===false){report.stoppedAtTransition=true;return;}
    if(state.feedbackNext&&state.key===stalledFeedback){
      throw new Error('Voltaire réaffiche la même correction après la reprise du module. La commande Suivant n’a pas été répétée.');
    }
    if(!Array.isArray(state.actions)||!state.actions.length)throw new Error('Plan du connecteur invalide.');
    if(attempted.has(state.key))throw new Error('La page n’a pas confirmé la dernière action. Aucun clic répété.');
    if(++transitions>5000)throw new Error('Trop de transitions sans fin de session reconnue.');
    if (state.kind === 'answer') await pause(min + Math.floor(Math.random() * (maxDelay - min + 1)));
    await checkpoint();
    const fresh=state.kind === 'answer' ? await read(cache.get(quizId)||null) : state;
    if(fresh.key!==state.key||fresh.kind!==state.kind)continue;
    attempted.add(state.key);
    options.onProgress?.({phase:'assistant',message:state.kind==='answer'?'Traitement de la question…':'Passage à l’étape suivante…',exercisesCompleted:report.exercisesCompleted});
    let clicked = false;
    let applied = false;
    let validated = false;
    const planned = fresh.actions;
    for (const action of planned) {
      await checkpoint();
      let current = await read(cache.get(quizId)||null);
      if (action.submit && (clicked || planned.some(item => item.type === 'fill'))) {
        const deadline = Date.now()+timeout;
        while (current.kind === 'waiting' && Date.now()<deadline) {
          await pause(200);
          await checkpoint();
          current = await read(cache.get(quizId)||null);
        }
        if (current.kind==='blocked'||current.kind==='unsupported') throw new Error(current.message);
        if (current.key!==state.key || current.kind!==state.kind) {
          throw new Error("La question a changé avant la validation. Réponse non soumise.");
        }
      }
      if (current.key!==state.key || current.kind!==state.kind) break;

      let target = action;
      if (action.type === 'fill') {
        target = current.actions.find(item => item.type === 'fill' && item.field === action.field);
        if (!target) continue;
        if (target.value !== action.value) throw new Error('La réponse attendue a changé pendant la saisie.');
      } else if (action.submit) {
        if (current.actions.some(item => item.type === 'fill' || item.selectionId != null)) {
          throw new Error('La réponse affichée a changé. Validation annulée.');
        }
        target = current.actions.find(item => item.submit);
        if (!target) break;
      } else if (action.emailTarget) {
        target = current.actions.find(item => item.emailTarget === action.emailTarget && item.text === action.text);
        if (!target) throw new Error('La cible du courriel a changé. Reprenez le courriel affiché.');
      } else if (action.tableauColumn) {
        target = current.actions.find(item => item.tableauColumn === action.tableauColumn);
        if (!target) throw new Error('La colonne du tableau Voltaire a changé. Vérifiez la carte sélectionnée.');
      } else if (provider==='seven' && action.type==='click') {
        // React may replace or reorder the controls between the two reads.
        if (action.selectionId != null) {
          target = current.actions.find(item => item.selectionId === action.selectionId);
          if (!target) continue;
          if (target.selected !== action.selected) throw new Error('Le choix 7Speaking attendu a changé.');
        } else {
          const clicks = current.actions.filter(item => item.type === 'click' && !item.submit);
          if (clicks.length !== 1) break;
          target = clicks[0];
        }
      }
      try {
        await apply(target);
      } catch (error) {
        if ((provider !== 'seven' && !target.emailTarget && !report.navigation?.timedAssessment) || !isUnsentLearningAction(error)) throw error;
        const site = SITES[provider].name;
        await checkpoint();
        const refreshed = await read(cache.get(quizId)||null);
        if (refreshed.kind === 'blocked' || refreshed.kind === 'unsupported') throw new Error(refreshed.message);
        if (refreshed.key !== state.key || refreshed.kind !== state.kind) {
          if (!applied && Date.now() - lastProgress < timeout) {
            attempted.delete(state.key);
            continue learning;
          }
          throw new Error(site + ' a changé d’écran avant l’action attendue. Reprenez la page affichée.', { cause: error });
        }
        const sameControl = candidate => ['type', 'text', 'submit', 'field', 'value', 'valueAttribute', 'selectionId',
          'selected', 'previousSelection', 'contextText', 'ariaLabel', 'targetTitle', 'dataAction', 'emailTarget'].every(key => candidate[key] === target[key]);
        const candidates = refreshed.actions.filter(sameControl);
        const label = target.ariaLabel || target.targetTitle || target.text || 'commande affichée';
        if (candidates.length !== 1 || target.submit && refreshed.actions.some(item => item.type === 'fill' || item.selectionId != null)) {
          throw new Error('La commande « ' + label + ' » a changé dans ' + site + '. Reprenez la page affichée.', { cause: error });
        }
        target = candidates[0];
        await apply(target).catch(secondError => {
          if (!isUnsentLearningAction(secondError)) throw secondError;
          throw new Error('La commande « ' + label + ' » reste inaccessible dans ' + site + '. Vérifiez la page affichée et reprenez.', { cause: secondError });
        });
      }
      applied = true;
      if (target.selectionId != null) {
        const deadline = Date.now() + timeout;
        for (;;) {
          await checkpoint();
          const selected = await read(cache.get(quizId)||null);
          if (selected.key === state.key && selected.kind === 'answer' &&
            !selected.actions.some(item => item.selectionId === target.selectionId)) break;
          if (!['waiting', 'answer'].includes(selected.kind) || Date.now() >= deadline) {
            throw new Error('Le changement de sélection 7Speaking n’a pas été confirmé.');
          }
          await pause(100);
        }
      }
      if (target.type === 'click') {
        clicked = true;
        validated ||= target.submit || /^(valider(?: la réponse)?|validate|check|submit)$/i.test(target.text);
      }
    }
    if (!clicked) {
      attempted.delete(state.key);
      if (Date.now()-lastProgress>timeout) throw new Error('La question a changé avant la validation.');
      continue;
    }
    if (state.kind==='answer') {
      pending={key:state.key,validated};
      assessmentInProgress ||= Boolean(report.navigation?.timedAssessment);
    }
    report.actions.push({type:state.kind,number:transitions});lastProgress=Date.now();
    // Await an observable question/phase change before continuing.
    let changed=false;
    let waitingMessage;
    do{
      await pause(200);await checkpoint();
      const after=await read(cache.get(quizId)||null);
      if (after.kind === 'unsupported' && options.skipUnsupported && !pending) {
        changed = true;
        break;
      }
      if(after.kind==='blocked'||after.kind==='unsupported')throw new Error(after.message);
      waitingMessage=after.kind==='waiting'?after.message:undefined;
      if(state.levelCompleted && after.levelMenuLoading && reopenLevel &&
        Date.now()-lastProgress>=Math.min(5000,timeout)){
        // The level URL can load without its level list. Re-enter the module
        // from the portal in the same tab, without replaying Retour au menu.
        await reopenLevel();
        if(closeAtNavigationStop())return;
        lastProgress=Date.now();
        changed=true;
        break;
      }
      // A spinner/temporarily empty DOM is not proof that a click succeeded.
      // quiz-data is an observable question awaiting a read, not an empty
      // loading screen. Hand it back to the outer loop so it can fetch once.
      if(after.kind!=='waiting'&&(after.key!==state.key||after.kind!==state.kind)){
        changed=true;attempted.clear();observed=after.kind+':'+after.key;break;
      }
      if(pending)break;
    }while(Date.now()-lastProgress<timeout);
    if(!changed&&!pending){
      const label=planned.at(-1)?.text;
      if(provider==='voltaire'&&state.feedbackNext&&reopenLevel&&currentModule()&&recoveredAt!==report.exercisesCompleted){
        recoveredAt=report.exercisesCompleted;
        stalledFeedback=state.key;
        report.actions.push({type:'transition-recovery',number:transitions,control:label});
        options.onProgress?.({phase:'navigation',message:'Voltaire ne confirme pas le passage à la suite. Reprise du même module depuis le portail…',
          exercisesCompleted:report.exercisesCompleted});
        await reopenLevel();
        if(closeAtNavigationStop())return;
        lastProgress=Date.now();
        continue;
      }
      throw new Error(['Transition non confirmée.', label && 'Commande : '+label+'.', waitingMessage].filter(Boolean).join(' '));
    }
  }
}
async function runLearningActivities(getPage, provider, options, report, { openCatalog, navigate = prepareLearningNavigation, runActivity = runLearningLoop }) {
  const visitedActivities = new Set();
  report.activities = [];
  for (;;) {
    await options.checkpoint();
    await openCatalog();
    const navigation = report.navigation = {};
    delete report.levelNavigation;
    delete report.siteCompleted;
    delete report.stopReason;
    delete report.stopMessage;
    delete report.stoppedAtTransition;
    try {
      await navigate(getPage(), provider, { ...options, visitedActivities }, navigation);
    } catch (error) {
      if (provider !== 'seven' || !['SEVEN_ACTIVITY_OPEN_UNCONFIRMED', 'SEVEN_ACTIVITY_TARGET_UNREACHABLE'].includes(error.code) || !navigation.activityId) throw error;
      visitedActivities.add(navigation.activityId);
      report.activities.push({ title: navigation.selected, status: 'skipped', exercisesCompleted: 0, reason: error.message });
      options.onProgress?.({ phase: 'navigation', message: 'Activité passée · ' + navigation.selected + ' · ' + error.message });
      continue;
    }
    if (!navigation.activityId) {
      report.stopReason = navigation.reason;
      const skipped = report.activities.filter(activity => activity.status === 'skipped');
      report.stopMessage = skipped.length && navigation.reason === 'catalog-exhausted'
        ? skipped.length + ' activité(s) passée(s). ' + skipped[0].reason
        : navigation.message;
      if (report.stopMessage) options.onProgress?.({ phase: 'navigation', message: report.stopMessage });
      return;
    }
    visitedActivities.add(navigation.activityId);
    const before = report.exercisesCompleted;
    const activity = { title: navigation.selected, status: 'running', exercisesCompleted: 0 };
    report.activities.push(activity);
    options.onProgress?.({ phase: 'navigation', message: 'Activité ouverte · ' + activity.title });
    try {
      const result = navigation.status === 'paused'
        ? { status: 'skipped', reason: navigation.message }
        : await runActivity(getPage(), provider, { ...options, skipUnsupported: true }, report);
      activity.status = result?.status ?? (report.siteCompleted ? 'completed' : 'stopped');
      if (provider === 'seven') {
        const id = new URL(getPage().url()).pathname.match(/^\/(?:document|quiz\/news)\/(\d+)\/?$/)?.[1];
        if (id) visitedActivities.add('/' + id);
      }
      activity.reason = result?.reason ?? report.stopReason;
      if (activity.status === 'skipped' || report.stoppedAtTransition && !report.siteCompleted) {
        options.onProgress?.({ phase: 'navigation', message: 'Activité passée · ' + activity.title + (activity.reason ? ' · ' + activity.reason : '') });
      }
    } catch (error) {
      activity.status = isCancellation(options.signal, error) ? 'stopped' : 'error';
      activity.reason = error.message;
      throw error;
    } finally {
      activity.exercisesCompleted = report.exercisesCompleted - before;
    }
    if (report.exercisesCompleted >= (options.maxUnits ?? Infinity)) return;
    if (report.stoppedAtTransition && options.settings?.learningAutoNext === false) return;
  }
}

async function run(provider,options={}) {
  const site=SITES[provider];if(!site)throw new Error('Site inconnu.');
  const report={test:'learning_connector',provider,status:'running',startedAt:new Date().toISOString(),exercisesCompleted:0,answersConfirmed:0,actions:[]};
  let browser,page,networkError,onResponse;
  const allActivities = options.settings?.startMode === 'all';
  const ownedPages = new Set();
  const checkpoint=async()=>{
    await options.checkpoint?.();
    options.signal?.throwIfAborted();
    if(networkError)throw networkError;
    if(page?.isClosed())throw new Error("L’onglet "+site.name+" a été fermé. Rouvrez l’entraînement pour reprendre la session.");
    if(page&&!matchesSite(page.url(),provider)&&!trustedUrl(page.url(),provider,{login:true,microsoft:true})){
      throw new Error('La page a quitté le site sélectionné. Connectez-vous au site dans Comet.');
    }
  };
  try{
    await checkpoint();options.onProgress?.({phase:'connection',message:'Connexion à '+site.name+'…'});
    const cdpUrl=normalizeCDPUrl(options.settings?.cdpUrl||process.env.CDP_URL||'http://127.0.0.1:9222');
    await ensureCometRunning(report,{cdpUrl,startUrl:site.home,
      executable:options.settings?.executable||undefined,userDataDir:options.settings?.userDataDir||undefined});
    browser=await chromium.connectOverCDP(cdpUrl,{noDefaults:true,timeout:15000});
    const foundPages=()=>browser.contexts().flatMap(c=>c.pages()).filter(p=>!p.isClosed()&&(matchesSite(p.url(),provider)||(provider==='voltaire'&&trustedUrl(p.url(),provider,{login:true}))));
    // A cold start restores tabs asynchronously. Reuse the site's new tab
    // instead of racing it with a second portal/session.
    const startPages = () => allActivities ? foundPages().filter(p => p.url() === site.home) : foundPages();
    let pages = allActivities && !report.startup?.started ? [] : startPages();
    if(report.startup?.started&&!pages.length){
      const restored=Date.now()+5000;
      do{await checkpoint();await delay(100,undefined,{signal:options.signal});pages=startPages();}while(!pages.length&&Date.now()<restored);
    }
    if(pages.length>1){
      const choices=await Promise.all(pages.map(async(p,index)=>{
        const title=(await p.title().catch(()=>''))||site.name;
        const path=new URL(p.url()).pathname;
        const label=provider==='seven'?(path==='/home'?'Catalogue':/\/login\/?$/.test(path)?'Connexion':
          path.replace(/^\/quiz\/news\/(\d+)\/?$/,'Quiz $1').replace(/^\/document\/(\d+)\/?$/,'Document $1')):'';
        return {title:label?title+' — '+label:title,action:'Reprendre cet onglet',joined:true,index};
      }));
      if(provider==='seven'){
        const counts=new Map();
        for(const choice of choices)counts.set(choice.title,(counts.get(choice.title)||0)+1);
        for(const choice of choices)if(counts.get(choice.title)>1)choice.title+=' (onglet '+(choice.index+1)+')';
      }
      if(!options.choose)throw new Error('Plusieurs onglets '+site.name+' ouverts : choisissez-en un dans Studio.');
      const selected=await options.choose(choices);if(!choices.includes(selected))throw new Error('Onglet invalide.');page=pages[selected.index];
    }else page=pages[0];
    if(!page){
      page = await openBackgroundPage(browser, options.signal);
      ownedPages.add(page);
      const response = await page.goto(site.home,{waitUntil:'domcontentloaded',timeout:30000});
      if (response?.status() === 429) throw new Error('Limite de requêtes du site atteinte (HTTP 429).');
    }
    const authenticate=diagnostics=>ensureAuthenticated(page,provider,{diagnostics,checkpoint:async()=>{
      await options.checkpoint?.();options.signal?.throwIfAborted();if(networkError)throw networkError;
    },signal:options.signal});
    const reauthenticate = async () => {
      options.onProgress?.({phase:'connection',message:'Reconnexion à '+site.name+' dans le même onglet…'});
      await authenticate(report.authenticationRecovery = {});
    };
    await authenticate(report.authentication={});
    await checkpoint();
    options.onProgress?.({phase:'instructions',message:'Lecture de la page '+site.name+'…'});
    onResponse=response=>{
      const u=new URL(response.url());
      const siteHost=matchesSite(response.url(),provider)||(provider==='seven'&&u.hostname==='platform.7speaking.com');
      if(siteHost&&response.status()===429)networkError=new Error('Limite de requêtes du site atteinte (HTTP 429). Session arrêtée sans nouvelle tentative.');
    };
    page.on('response',onResponse);
    if (allActivities) {
      let first = true;
      await runLearningActivities(() => page, provider, { ...options, checkpoint, onPageChange, reauthenticate }, report, {
        openCatalog: async () => {
          if (first) { first = false; return; }
          const response = await page.goto(site.home, {waitUntil:'domcontentloaded',timeout:20000});
          if (response?.status() === 429) throw new Error('Limite de requêtes du site atteinte (HTTP 429).');
          await authenticate(report.authenticationRecovery = {});
        }
      });
      report.status = 'success';
      return report;
    }
    const route=new URL(page.url()).pathname;
    const active=provider==='seven'?/^\/(?:document|quiz\/news|professional-survival-kit|workshop\/linguistic-content\/grammar\/sheet)\/\d+(?:\/|$)/.test(route):/\/(?:exercice|entrainement|evaluation)(?:\/|$)/.test(route);
    if(options.chooseCourse||!active){
      if(active&&options.chooseCourse){
        const catalog=provider==='seven'?site.home:new URL('/selection-module',page.url()).href;
        await checkpoint();await page.goto(catalog,{waitUntil:'domcontentloaded',timeout:20000});
      }
      await prepareLearningNavigation(page,provider,{...options,checkpoint,reauthenticate,onPageChange},report.navigation={});
    }
    async function onPageChange(nextPage) {
      if(nextPage===page)return;
      const previous = page;
      previous.off('response',onResponse);
      page=nextPage;
      ownedPages.add(nextPage);
      nextPage.on('response',onResponse);
      // A popup can replace a tab opened by Orbilume. Keep personal tabs intact.
      if (ownedPages.has(previous)) {
        await previous.close().catch(() => {});
        if (previous.isClosed()) ownedPages.delete(previous);
      }
    }
    if(report.navigation?.status==='paused'){
      report.stoppedAtTransition=true;
      report.stopReason=report.navigation.reason;
      options.onProgress?.({phase:'navigation',message:report.navigation.message,exercisesCompleted:0});
    }else{
      await runLearningLoop(page,provider,{...options,checkpoint,onPageChange,reauthenticate},report);
    }
    report.status='success';
  }catch(error){report.status=isCancellation(options.signal,error)?'cancelled':'error';report.error=report.status === 'cancelled' ? 'Session arrêtée.' : error.message;}
  finally {
    if (onResponse) page?.off('response', onResponse);
    await Promise.all([...ownedPages].filter(tab => !tab.isClosed() && (allActivities || tab !== page))
      .map(tab => tab.close().catch(() => {})));
    await browser?.close().catch(() => {});
    report.finishedAt = new Date().toISOString();
  }
  return report;
}
module.exports={SITES,matchesSite,readLearningNavigation,prepareLearningNavigation,runLearningLoop,runLearningActivities,run};
