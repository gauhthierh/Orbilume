'use strict';
const {setTimeout:delay}=require('node:timers/promises');
const {applyLearningAction,isUnsentLearningAction}=require('./learning-page.cjs');

// Standalone page reader: semantic labels and live controls, no generated React classes.
function readLearningNavigation(input){
  const {provider,resumeModule,includeRevision,includeValidation,selectedValidation,selectedTimedAssessment,selectedSeven}=typeof input==='string'?{provider:input}:input;
  const clean=value=>String(value||'').replace(/\s+/g,' ').trim();
  const assessment=/(?:^|[^\p{L}])(?:validation|test blanc|évaluation|certification)(?!\p{L})/iu;
  const assessmentType = value => {
    if (/test blanc/i.test(value)) return 'mock-test';
    if (/évaluation initiale/i.test(value)) return 'initial-assessment';
    if (/validation/i.test(value)) return 'validation';
    if (/certification/i.test(value)) return 'certification';
    return 'assessment';
  };
  const validationTitle = value => value.match(/validation des niveaux \d+ à \d+/i)?.[0].toLocaleLowerCase('fr');
  const completed=/(?:^|\D)100\s*%|\b(?:parcours|module|entraînement)\s+(?:terminé|achevé|complété)\b/i;
  const text=el=>(el.innerText||el.textContent||'').trim();
  const visible=el=>!!el.getClientRects().length&&getComputedStyle(el).visibility==='visible'&&
    !el.closest('[hidden],[aria-hidden="true"],[inert],.slick-cloned');
  const enabled=el=>!el.matches(':disabled')&&!el.closest('[aria-disabled="true"]');
  const selector='a[href],button,[role="button"]';
  const controls=[...document.querySelectorAll(selector)].map((el,index)=>({el,index})).filter(x=>visible(x.el));
  const describe=({el,index},context)=>({type:'click',selector,index,text:text(el),
    ...(context?{contextText:text(context)}:{}),...(el.tagName==='A'?{href:el.href}:{})});
  const path=location.pathname, key=location.origin+path;
  const body=document.body?.innerText||'';
  if(/trop de requêtes|too many requests|rate limit/i.test(body))return {kind:'blocked',key,message:'Limite de requêtes du site atteinte. Aucune nouvelle tentative.'};
  if(/\/(?:login|connexion)(?:\/|$)/i.test(path)||
    [...document.querySelectorAll('input[type="password"]')].some(visible))return {kind:'login',key};
  if(provider==='seven'){
    const activityPath = /^\/(?:document|quiz\/news|professional-survival-kit|workshop\/linguistic-content\/grammar\/sheet)\/\d+(?:\/|$)/;
    if (activityPath.test(path)) return { kind: 'activity', key };
    const studyTabs = [...document.querySelectorAll('.appBarTabs__testTab, button, [role="tab"], [role="button"]')].filter(el =>
      visible(el) && /^(?:test de compréhension|comprehension test)$/i.test(clean(el.getAttribute('aria-label') || text(el))));
    if (studyTabs.length === 1) return { kind: 'activity', key };
    if (selectedSeven) {
      const dialogs = [...document.querySelectorAll('[role="dialog"],dialog[open],[aria-modal="true"]')].filter(visible)
        .filter(box => [...box.querySelectorAll('h1,h2,h3,h4,[role="heading"],strong')].some(heading => {
          const title = clean(text(heading));
          return title && (selectedSeven.title === title || selectedSeven.title.startsWith(title + ' '));
        }));
      if (dialogs.length) {
        const dialog = dialogs.length === 1 ? dialogs[0] : null;
        const open = controls.filter(({ el }) => dialog?.contains(el) && enabled(el) &&
          /^(?:démarrer|commencer|ouvrir(?: le document)?|accéder au document|reprendre|start)$/i.test(clean(text(el))));
        const previewKey = key + ':selected-preview';
        if (open.length === 1) return { kind: 'entry', key: previewKey, action: describe(open[0], dialog) };
        return { kind: 'waiting', key: previewKey, message: 'Attente de la commande d’ouverture du document 7Speaking sélectionné.' };
      }
    }
    const catalog='.learningSection__scrollableList__content .MuiButtonBase-root[role="button"], .carousel__items .MuiButtonBase-root[role="button"], .scrollableList .scrollableList__content .MuiButtonBase-root';
    const cards=new Map();
    for(const item of controls){
      const {el}=item;if(!enabled(el))continue;
      let u;try{u=new URL(el.getAttribute('href')||location.href,location.href);}catch{continue;}
      if(u.origin!==location.origin)continue;
      const linked=el.tagName==='A'&&activityPath.test(u.pathname);
      const searchCard = /^\/search-results\/?$/.test(path) && el.matches('.MuiButtonBase-root[role="button"]') &&
        !!el.querySelector('.list__title h3');
      const card=(el.matches(catalog)||searchCard)&&/\b(?:vidéo|video|audio)\b/i.test(text(el));
      if(!linked&&!card)continue;
      const title=clean(text(el));const id=linked?u.pathname:title;
      if(!title||title.length>300)continue;
      // The same activity can be mounted in several carousels. Prefer the
      // copy taking pointer input over an earlier copy behind a clip or overlay.
      const rect=el.getBoundingClientRect();
      const reachable=[0.25,0.5,0.75].some(x=>[0.25,0.5,0.75].some(y=>
        el.contains(document.elementFromPoint(rect.left+rect.width*x,rect.top+rect.height*y))));
      if(cards.has(id)&&(!reachable||cards.get(id).reachable))continue;
      const level = u.pathname.startsWith('/workshop/linguistic-content/grammar/') || /^grammaire\b/i.test(title)
        ? 'Grammaire' : u.pathname.startsWith('/professional-survival-kit/') ? 'Anglais professionnel' : 'Activité 7Speaking';
      cards.set(id,{reachable,choice:{...describe(item),title,url:u.href,level,action:'Ouvrir',joined:true}});
    }
    const choices=[...cards.values()].map(({choice})=>choice);
    if(choices.length)return {kind:'catalog',key,choices};
    return {kind:'waiting',key,message:'La liste d’actualités 7Speaking n’est pas disponible sur cette page.'};
  }
  // Portal has two ENTRAÎNEMENT links: never enter the sign-language product.
  const entries=[];
  for(const item of controls.filter(x=>enabled(x.el)&&/^entra[îi]nement$/i.test(clean(text(x.el))))){
    let card=item.el.parentElement;
    for(let n=0;card&&n<6;n++,card=card.parentElement){
      if(card.querySelectorAll(selector).length>1)break;
      if(/\bprojet voltaire\b/i.test(clean(text(card)))){entries.push(describe(item,card));break;}
    }
  }
  if(entries.length===1)return {kind:'entry',key,action:entries[0]};
  if(path==='/redirection'){
    const back=controls.filter(x=>enabled(x.el)&&/^retour à la connexion$/i.test(clean(text(x.el))));
    if(back.length===1)return {kind:'entry',key,action:describe(back[0])};
  }
  const startLabel=/^(?:commencer|reprendre|continuer)$/i;
  const allStarts=controls.filter(x=>startLabel.test(clean(text(x.el))));
  const starts=allStarts.filter(x=>enabled(x.el));
  const revisionLabel = /^réviser$/i;
  if(path==='/niveaux'){
    if (selectedTimedAssessment === 'mock-test') {
      const rowSelector = 'li div';
      const rows = [...document.querySelectorAll(rowSelector)].map((el, index) => ({ el, index })).filter(({ el }) => {
        if (!visible(el) || !enabled(el) || el.closest('[aria-disabled="true"]') || !/^test blanc$/i.test(clean(text(el)))) return false;
        const key = Object.keys(el).find(name => name.startsWith('__reactProps$'));
        return getComputedStyle(el).cursor === 'pointer' && typeof el[key]?.onClick === 'function';
      });
      if (rows.length === 1) {
        return { kind: 'entry', key, action: { ...describe(rows[0]), selector: rowSelector } };
      }
      return { kind: 'waiting', key, message: 'Attente de la ligne Test blanc dans les niveaux d’Orthotypographie.' };
    }

    if(starts.length===1){
      const item=starts[0];
      let card=item.el.parentElement;
      while(card&&card!==document.body&&clean(text(card))===clean(text(item.el)))card=card.parentElement;
      if (card && card !== document.body && assessment.test(clean(text(card)))) {
        if (!selectedValidation || validationTitle(clean(text(card))) !== selectedValidation) {
          return {kind:'paused',key,reason:'assessment',message:'Voltaire propose une évaluation pour poursuivre ce parcours.'};
        }
      } else if (selectedValidation) {
        return {kind:'waiting',key,message:'Attente de l’écran correspondant à la validation sélectionnée.'};
      }
      return {kind:'entry',key,action:describe(item,card&&card!==document.body?card:null)};
    }
    return {kind:'waiting',key,message:'Le niveau Voltaire n’est pas encore prêt à commencer.'};
  }
  if(/\/selection-module(?:\/|$)/.test(path)){
    const choices=[],modules=[];let loading=false;
    const sectionLabels=[...document.querySelectorAll('div,span,h1,h2,h3,h4')].filter(el=>visible(el)&&
      /^(?:Orthographe|Expression|Expression Orale|Courriel)$/i.test(clean(text(el))));
    const catalogControls = controls.filter(({el}) => startLabel.test(clean(text(el))) || revisionLabel.test(clean(text(el))));
    for(const item of catalogControls){
      let card=item.el.parentElement;
      while(card&&card!==document.body&&clean(text(card))===clean(text(item.el)))card=card.parentElement;
      if(!card||card===document.body||[...card.querySelectorAll(selector)].filter(el=>startLabel.test(clean(text(el))) || revisionLabel.test(clean(text(el)))).length!==1){loading=true;continue;}
      const context=clean(text(card));
      const sectionNode=sectionLabels.filter(el=>!!(el.compareDocumentPosition(item.el)&Node.DOCUMENT_POSITION_FOLLOWING)).at(-1);
      const section=sectionNode?clean(text(sectionNode)):'';
      const name=text(card).split(/\n/).map(clean).find(line=>line&&
        !/^(?:\d+\s*%|niveau\s|commencer|reprendre|continuer|réviser|effectuez l[’']évaluation)/i.test(line))||
        (assessment.test(context)?section:'');
      if(!name){loading=true;continue;}
      const title=[section&&section!==name&&section,name].filter(Boolean).join(' — ');
      const label = clean(text(item.el));
      const status = assessment.test(context) ? 'assessment' : completed.test(context) || revisionLabel.test(label) ? 'completed' :
        /terminer le précédent|pas inclus/i.test(context) ? 'locked' : enabled(item.el) ? 'ready' : 'loading';
      const identity={title,name,section};
      modules.push({
        ...identity, status,
        ...(status === 'assessment' ? { assessmentType: assessmentType(context) } : {}),
        ...(revisionLabel.test(label) ? { revisionAvailable: enabled(item.el) } : {})
      });
      if(status==='loading')loading=true;
      const revision = includeRevision && status === 'completed' && revisionLabel.test(label) && enabled(item.el);
      const validation = includeValidation && status === 'assessment' && assessmentType(context) === 'validation' &&
        enabled(item.el) && validationTitle(context);
      const type = status === 'assessment' ? assessmentType(context) : null;
      const timedAssessment = includeValidation && enabled(item.el) && (
        (type === 'mock-test' && /^orthotypographie$/i.test(name) && (revisionLabel.test(label) || startLabel.test(label))) ||
        (type === 'initial-assessment' && /^(?:Expression|Courriel)$/i.test(name))
      ) ? type : null;
      if (status !== 'ready' && !revision && !validation && !timedAssessment) continue;
      choices.push({ ...describe(item, card), ...identity, url: location.href,
        level: timedAssessment === 'mock-test' ? 'Test blanc chronométré' :
          timedAssessment ? 'Évaluation initiale chronométrée' : validation ? 'Validation' : revision ? 'Révision' : 'Entraînement',
        action: timedAssessment ? 'Démarrer la tentative' : label, joined: true,
        ...(timedAssessment ? { timedAssessment } : {}),
        ...(validation ? { assessment: validation } : {}) });
    }
    const unavailableLabels = [...document.querySelectorAll('div,span,p')].filter(el => visible(el) &&
      /^ce parcours n[’']est pas inclus(?: dans votre entraînement)?[.!]?$/i.test(clean(text(el))));
    for (const unavailable of unavailableLabels) {
      const sectionNode = sectionLabels.filter(el =>
        el.compareDocumentPosition(unavailable) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
      if (sectionNode) {
        const name = clean(text(sectionNode));
        modules.push({ title: name, name, section: name, status: 'not-included' });
      }
    }
    // A completed module can lose its start button entirely. Look for its
    // exact label and terminal state together in its own card.
    if(resumeModule?.name){
      const normalize=value=>clean(value).normalize('NFC').toLocaleLowerCase('fr');
      const labels=[...document.querySelectorAll('div,span,h1,h2,h3,h4')].filter(el=>
        visible(el)&&normalize(text(el))===normalize(resumeModule.name));
      for(const label of labels.filter(el=>!labels.some(other=>other!==el&&el.contains(other)))){
        let card=label.parentElement;
        for(let depth=0;card&&card!==document.body&&depth<6;depth++,card=card.parentElement){
          if(catalogControls.some(item=>card.contains(item.el)))break;
          if(!completed.test(clean(text(card))))continue;
          const sectionNode=sectionLabels.filter(el=>!!(el.compareDocumentPosition(label)&Node.DOCUMENT_POSITION_FOLLOWING)).at(-1);
          const section=sectionNode?clean(text(sectionNode)):'';
          const name=clean(text(label));
          modules.push({title:[section,name].filter(Boolean).join(' — '),name,section,status:'completed'});
          break;
        }
      }
    }
    const uniqueModules=[...new Map(modules.map(module=>[JSON.stringify(module),module])).values()];
    if(choices.length||resumeModule)return {kind:'catalog',key,choices,modules:uniqueModules};
    if(!loading&&uniqueModules.length){
      const assessmentRequired=uniqueModules.some(module=>module.status==='assessment');
      return {kind:'unavailable',key,modules:uniqueModules,reason:assessmentRequired?'assessment':'no-training',message:assessmentRequired?
        'Voltaire ne propose plus d’entraînement accessible. Les parcours restants demandent une évaluation initiale ou une validation.' :
        'Voltaire ne propose actuellement aucun entraînement à poursuivre dans ce catalogue.'};
    }
    return {kind:'waiting',key,message:'Chargement des modules Voltaire en cours…'};
  }
  if(/\/(?:exercice|entrainement|evaluation)(?:\/|$)/.test(path))return {kind:'activity',key};
  return {kind:'waiting',key,message:'Le portail ou la liste des modules Voltaire n’est pas encore disponible.'};
}

function findModule(items, previous) {
  const clean=value=>String(value||'').normalize('NFC').replace(/\s+/g,' ').trim().toLocaleLowerCase('fr');
  const sameTitle=items.filter(item=>clean(item.title)===clean(previous.title));
  if(sameTitle.length)return sameTitle;
  return items.filter(item=>clean(item.name)===clean(previous.name)&&
    (!previous.section||!item.section||clean(item.section)===clean(previous.section)));
}

function activityIdentity(provider, item) {
  if (provider === 'seven' && item.href) {
    return new URL(item.href).pathname.replace(/^\/(?:document|quiz\/news)\/(\d+)\/?$/, '/$1');
  }
  return item.title.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('fr');
}

async function prepareLearningNavigation(page,provider,options={},diagnostics={},dependencies={}){
  const checkpoint=options.checkpoint||(async()=>options.signal?.throwIfAborted());
  const wait=dependencies.wait||((ms)=>delay(ms,undefined,{signal:options.signal}));
  const resumeModule=provider==='voltaire'?options.resumeModule:null;
  const showOptionalVoltaireCourses = provider === 'voltaire' && options.chooseCourse && typeof options.choose === 'function' &&
    !resumeModule && !options.visitedActivities;
  let selectedValidation, selectedTimedAssessment, previousSevenChoice;
  const read=dependencies.read||(async()=>{
    try {
      return await page.evaluate(readLearningNavigation, {
        provider, resumeModule, selectedValidation, selectedTimedAssessment, selectedSeven: previousSevenChoice,
        includeRevision: showOptionalVoltaireCourses, includeValidation: showOptionalVoltaireCourses
      });
    } catch (error) {
      if(!/Execution context was destroyed|Cannot find context with specified id|because of a navigation/i.test(error.message))throw error;
      return {kind:'waiting',message:'Chargement du catalogue après la navigation.'};
    }
  });
  const stop=(reason,message)=>{
    diagnostics.status='paused';
    diagnostics.reason=reason;
    diagnostics.message=message;
  };
  const act=dependencies.apply|| (async action=>{
    if(action.href){
      const u=new URL(action.href);const host=u.hostname;
      const trusted=u.protocol==='https:'&&!u.username&&!u.password&&(provider==='seven'?host==='user.7speaking.com':host==='compte.groupe-voltaire.fr'||host==='projet-voltaire.fr'||host.endsWith('.projet-voltaire.fr'));
      if(!trusted)throw new Error('Lien d’entraînement dirigé vers un domaine non pris en charge.');
      const href=await page.evaluate(a=>{
        const clean=value=>String(value||'').replace(/\s+/g,' ').trim();
        const expected=new URL(a.href);
        const portal=expected.hostname==='compte.groupe-voltaire.fr'&&/^\/user\/universe\/\d+\/tool\/pv\/ws\/apprentissage\/?$/.test(expected.pathname);
        // React can insert controls and renew portal tickets between reads.
        // Reacquire the same product link, never a link at an old numeric index.
        const matches=[...document.querySelectorAll(a.selector)].filter(el=>{
          if(el.tagName!=='A'||!el.isConnected||!el.getClientRects().length||el.closest('[hidden],[aria-hidden="true"]')||getComputedStyle(el).visibility==='hidden'||el.matches('[aria-disabled="true"]')||clean(el.innerText||el.textContent)!==clean(a.text))return false;
          let current;try{current=new URL(el.href);}catch{return false;}
          if(current.username||current.password||current.protocol!=='https:'||
            !(el.href===a.href||portal&&current.origin===expected.origin&&current.pathname===expected.pathname))return false;
          if(a.contextText){
            let parent=el.parentElement,matched=false;
            for(let n=0;parent&&n<8;n++,parent=parent.parentElement)if(clean(parent.innerText||parent.textContent)===clean(a.contextText)){matched=true;break;}
            if(!matched)return false;
          }
          return true;
        });
        if(matches.length!==1)throw Error('Lien d’entraînement introuvable ou ambigu après actualisation.');
        return matches[0].href;
      },action);
      await checkpoint();await page.goto(href,{waitUntil:'domcontentloaded',timeout:20000});
    }else {
      await applyLearningAction(page, action, { checkpoint, activateInBackground: true });
    }
  });
  const attempted=new Set();let pending=null;
  let reconnected=false, exhaustedSince;
  const sameActivity=(item,selected)=>item.href&&selected.href?
    item.href===selected.href:item.title===selected.title&&item.href===selected.href;
  const timeout=dependencies.timeoutMs??20000;let deadline=Date.now()+timeout;
  diagnostics.transitions=[];
  let opener = provider === 'seven' && !dependencies.read && options.onPageChange ? page : null;
  const pendingPopups = new Set();
  let openingSelected = false;
  const capturePopup = opened => { if (openingSelected) pendingPopups.add(opened); };
  opener?.on('popup', capturePopup);
  try {
    for (;;) {
      await checkpoint();
      for (const popup of pendingPopups) {
        if (popup.isClosed()) { pendingPopups.delete(popup); continue; }
        const opened = new URL(popup.url());
        if (opened.origin !== 'https://user.7speaking.com' ||
            !/^\/(?:login|connexion)(?:\/|$)|^\/(?:document|quiz\/news|professional-survival-kit|workshop\/linguistic-content\/grammar\/sheet)\/\d+(?:\/|$)/.test(opened.pathname)) continue;
        pendingPopups.delete(popup);
        opener.off('popup', capturePopup);
        opener = page = popup;
        opener.on('popup', capturePopup);
        openingSelected = false;
        pending = null;
        await options.onPageChange(page);
        break;
      }
      let state;
      try{state=await read();}catch(error){
        if(!/Execution context was destroyed|because of a navigation/i.test(error.message))throw error;
        if(Date.now()>=deadline)throw new Error('Le chargement de l’entraînement n’a pas abouti.');
        await wait(200);continue;
      }
      diagnostics.pageUrl=state.key;diagnostics.state=state.kind;
      if (provider === 'voltaire' && state.modules) {
        diagnostics.catalog = state.modules.map(({ title, status, assessmentType, revisionAvailable }) =>
          ({ title, status, assessmentType, revisionAvailable }));
      }
      if(state.kind==='blocked')throw new Error(state.message);
      if(state.kind==='paused')return stop(state.reason,state.message);
      if(state.kind==='unavailable'){
        // Enrollment data may replace locked/default cards at any time during
        // loading. Poll the existing DOM until the deadline, without reloading.
        if(Date.now()>=deadline){
          if(provider==='voltaire'&&state.reason)return stop(state.reason,state.message);
          throw new Error(state.message);
        }
        await wait(250);continue;
      }
      if(state.kind==='login'){
        if(!options.reauthenticate||reconnected){
          throw new Error('La session du site n’est pas connectée. Enregistrez le compte dans Studio ou terminez la connexion dans Comet.');
        }
        reconnected=true;
        await options.reauthenticate();
        await checkpoint();
        pending=null;
        attempted.clear();
        deadline=Date.now()+timeout;
        continue;
      }
      if(pending&&(state.kind==='waiting'||pending.key===state.key&&pending.kind===state.kind)){
        if (Date.now() >= deadline) {
          if (provider === 'seven') {
            throw Object.assign(new Error('L’ouverture du document 7Speaking sélectionné n’a pas été confirmée. Vérifiez le document ou la fenêtre affichée dans Comet.'),
              { code: 'SEVEN_ACTIVITY_OPEN_UNCONFIRMED' });
          }
          if (resumeModule && pending.kind === 'catalog') {
            return stop('module-open-unconfirmed', 'Voltaire ne confirme pas la reprise de « ' + resumeModule.name +
              ' ». Les réponses déjà confirmées figurent dans le rapport. Reprenez depuis le catalogue ouvert dans Comet.');
          }
          throw new Error('L’ouverture de l’entraînement n’a pas été confirmée. Aucun clic répété.');
        }
        await wait(250);continue;
      }
      pending=null;
      if(state.kind==='activity'){diagnostics.status='ready';return;}
      if(state.kind==='catalog'){
        let chosen;
        if(resumeModule){
          const choices=findModule(state.choices,resumeModule);
          if(choices.length===1)chosen=choices[0];
          else {
            const modules=findModule(state.modules||[],resumeModule);
            const status=modules.length===1?modules[0].status:null;
            if(!choices.length&&status==='completed'){
              return stop('module-completed','Le module « '+resumeModule.name+' » est terminé sur Voltaire.');
            }
            if(!choices.length&&status==='assessment'){
              return stop('assessment','Voltaire propose une évaluation pour poursuivre « '+resumeModule.name+' ».');
            }
            if(Date.now()>=deadline){
              const ambiguous=choices.length>1||modules.length>1;
              return stop(ambiguous?'ambiguous-module':'module-unavailable',ambiguous?
                'Voltaire affiche plusieurs modules correspondant à « '+resumeModule.name+' ». Choisissez le parcours dans Studio.' :
                'Voltaire ne propose plus « '+resumeModule.name+' » en entraînement. Le catalogue est ouvert dans Comet.');
            }
            await wait(250);continue;
          }
        } else if(provider==='seven'&&previousSevenChoice){
          const choices=state.choices.filter(item=>sameActivity(item,previousSevenChoice));
          if(choices.length!==1){
            if(Date.now()>=deadline)throw new Error('L’activité 7Speaking sélectionnée a disparu du catalogue. Rouvrez ce parcours dans Studio.');
            await wait(250);continue;
          }
          chosen=choices[0];
        } else if (options.visitedActivities) {
          chosen = state.choices.find(item => !options.visitedActivities.has(activityIdentity(provider, item)));
          if (!chosen) {
            exhaustedSince ??= Date.now();
            if (Date.now() >= deadline || Date.now() - exhaustedSince >= 1500) {
              return stop('catalog-exhausted', 'Toutes les activités accessibles de ce catalogue ont été parcourues.');
            }
            await wait(250);
            continue;
          }
          exhaustedSince = undefined;
          if (provider === 'seven') previousSevenChoice = chosen;
        } else {
          const choose=options.choose;
          if(!choose&&state.choices.length>1)throw new Error('Choisissez l’entraînement à ouvrir dans Studio.');
          chosen=choose?await choose(state.choices):state.choices[0];
          if(!state.choices.includes(chosen))throw new Error('Activité invalide.');
          if(provider==='seven'){
            previousSevenChoice=chosen;
            deadline=Date.now()+timeout;
          }
        }
        await checkpoint();
        const fresh=await read();
        if(provider==='seven'&&fresh.kind==='login')continue;
        if(fresh.kind==='blocked')throw new Error(fresh.message);
        const matching=fresh.kind==='catalog'&&fresh.key===state.key?(resumeModule?
          findModule(fresh.choices,resumeModule):provider==='seven'?
            fresh.choices.filter(item=>sameActivity(item,chosen)):
            fresh.choices.filter(c=>c.title===chosen.title&&c.text===chosen.text&&c.contextText===chosen.contextText&&c.href===chosen.href)):[];
        if(matching.length!==1){
          if((resumeModule||provider==='seven'||options.visitedActivities)&&Date.now()<deadline){await wait(250);continue;}
          if(resumeModule)return stop('catalog-changed','Le catalogue Voltaire a changé pendant la reprise. Choisissez le parcours dans Studio.');
          throw new Error('La liste a changé pendant le choix. Relancez la sélection.');
        }
        const match=matching[0];
        state={...fresh,action:match};diagnostics.selected=match.title;
        if (match.assessment) {
          selectedValidation = match.assessment;
          diagnostics.assessment = match.assessment;
        }
        if (match.timedAssessment) {
          selectedTimedAssessment = match.timedAssessment;
          diagnostics.timedAssessment = match.timedAssessment;
        }
        if (options.visitedActivities) diagnostics.activityId = activityIdentity(provider, match);
        if(match.name)diagnostics.module={title:match.title,name:match.name,section:match.section};
      }
      if(state.action){
        const signature=state.key+':'+state.action.text+':'+(state.action.contextText||'');
        if(attempted.has(signature))throw new Error('L’ouverture de l’entraînement n’a pas été confirmée. Aucun clic répété.');
        await checkpoint();
        try {
          openingSelected = Boolean(previousSevenChoice);
          await act(state.action);
        } catch (error) {
          openingSelected = false;
          if (provider === 'voltaire' && /Execution context was destroyed|Cannot find context with specified id|because of a navigation/i.test(error.message)) {
            // Le document a changé pendant l'action. Observer la destination
            // avant de décider si l'entrée a abouti, sans répéter la commande.
            attempted.add(signature);
            deadline = Date.now() + timeout;
            pending = { key: state.key, kind: state.kind };
            await wait(250);
            continue;
          }
          if (provider !== 'seven' || !isUnsentLearningAction(error)) throw error;
          if (Date.now() >= deadline) {
            throw Object.assign(new Error('La commande « ' + (diagnostics.selected || state.action.text) +
              ' » reste inaccessible dans le catalogue 7Speaking. Aucun clic envoyé.', { cause: error }),
            { code: 'SEVEN_ACTIVITY_TARGET_UNREACHABLE' });
          }
          await wait(250);
          continue;
        }
        attempted.add(signature);
        deadline = Date.now() + timeout;
        diagnostics.transitions.push(state.kind);pending={key:state.key,kind:state.kind};
      }
      if(Date.now()>=deadline)throw new Error(state.message||'Liste d’entraînements non disponible après le chargement du site.');
      await wait(250);
    }
  } finally {
    opener?.off('popup', capturePopup);
    await Promise.all([...pendingPopups].filter(tab => !tab.isClosed() &&
      (tab.url() === 'about:blank' || new URL(tab.url()).origin === 'https://user.7speaking.com'))
      .map(tab => tab.close().catch(() => {})));
  }
}
module.exports={readLearningNavigation,prepareLearningNavigation};
