'use strict';
const { pointerClick } = require('./pointer-action.cjs');

// Executed in the page, without timers, prototype patches or React writes.
// DOM/React shapes were reviewed in the repositories listed in THIRD-PARTY.md.
function readLearningPage({ provider, quiz = null, diagnostics = false }) {
  const norm = value => {
    const decoder=document.createElement('textarea');
    decoder.innerHTML=String(value || '').replace(/<[^>]*>/g, '');
    return decoder.value.replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  };
  const visible = el => !!el.getClientRects().length && !el.closest('[hidden],[aria-hidden="true"],[inert]') &&
    getComputedStyle(el).visibility === 'visible';
  const items = selector => [...document.querySelectorAll(selector)].map((el, index) => ({ el, index })).filter(x => visible(x.el));
  const target = (selector, item) => ({ selector, index: item.index, text: (item.el.innerText || item.el.textContent || '').trim(),
    ...(item.el.hasAttribute('value') ? { valueAttribute: item.el.getAttribute('value') } : {}) });
  const buttons = 'button, [data-testid="button"], [role="button"]';
  const button = expression => items(buttons).find(x => expression.test((x.el.innerText || x.el.textContent || '').trim()) && !x.el.matches(':disabled,[aria-disabled="true"]'));
  const body = document.body?.innerText || '';
  const route = location.pathname;
  const result = (kind, key, extra = {}) => ({ kind, key: `${location.origin}${route}:${key}`, ...extra });
  const click = (key, item, selector = buttons, extra = {}) => result('action', key, { actions: [{ type: 'click', ...target(selector, item) }], ...extra });
  if (/trop de requêtes|too many requests|rate limit/i.test(body)) return result('blocked', 'rate-limit', { message: 'Limite de requêtes du site atteinte. Session arrêtée.' });
  if (provider === 'seven') {
    if (/^\/(?:login|connexion)(?:\/|$)/i.test(route) || items('input[type="password"]').length) {
      return result('blocked', 'session-expired', {message:'La session 7Speaking a expiré. Reconnectez-vous dans Comet avant de reprendre.'});
    }
    if (items('.result-container').length) return result('done', 'results');

    const titles = items('.question__title, .question_title');
    if (titles.length > 1) return result('waiting','question-loading',{message:'Attente de l’affichage d’une seule question 7Speaking.'});
    const heading = titles[0]?.el;
    const title = heading?.textContent?.trim() || '';
    const strip = value => norm(value).normalize('NFC').replace(/\\[rn]|[_\s\u200B]/g, '');
    const matchesTitle = q => title && q && strip(q.question || q.title) === strip(title);
    let question = null;
    const possible = new Map();
    const roots = [heading, heading?.closest('.question_content, .question__form')].filter(Boolean);
    const seen = new Set();
    for (const root of roots) {
      const fiberKey = Object.keys(root).find(k => k.startsWith('__reactFiber$'));
      let fiber = root[fiberKey];
      while (fiber && !seen.has(fiber) && seen.size < 100) {
        seen.add(fiber);
        const props = fiber.memoizedProps;
        if (matchesTitle(props?.question) && props.question.answerOptions) {
          question = props.question;
          break;
        }
        if (Array.isArray(props?.questions)) {
          for (const candidate of props.questions.filter(matchesTitle)) {
            possible.set(candidate.id ?? candidate, candidate);
          }
        }
        fiber = fiber.return;
      }
      if (question) break;
    }
    const cached = quiz?.questions?.data;
    if (!question && Array.isArray(cached)) {
      for (const candidate of cached.filter(matchesTitle)) possible.set(candidate.id ?? candidate, candidate);
    }
    if (!question && possible.size === 1) question = possible.values().next().value;

    const scopedButtons = '.question__btns__container :is(' + buttons + ')';
    const inlineControls = items(scopedButtons);
    const controlSelector = inlineControls.length ? scopedButtons : buttons;
    const controls = inlineControls.length ? inlineControls : items(buttons);
    const next = controls.filter(({el}) => /^(suivant|next|continuer|continue)$/i.test(el.innerText.trim()) &&
      !el.matches(':disabled,[aria-disabled="true"]'));
    if (title && next.length === 1) return click('next:' + (question?.id ?? '') + ':' + title, next[0], controlSelector);
    if (next.length > 1) return result('waiting','next-ambiguous',{message:'Plusieurs boutons Suivant ou Continuer sont visibles dans le quiz 7Speaking.'});

    if (title && question) {
      const key = 'question:' + question.id + ':' + title;
      const validators = controls.filter(({el}) => /^(valider(?: la réponse)?|validate|check|submit)$/i.test(el.innerText.trim()));
      if (validators.length !== 1) return result('waiting', key, { message: 'Attente du bouton de validation 7Speaking.' });
      const submit = {type:'click',submit:true,...target(controlSelector,validators[0])};
      const options = question.answerOptions?.options;
      const answers = question.answerOptions?.answer;
      if (question.variant === 'choice' && Array.isArray(answers) && answers.length === 1 && answers[0]?.id != null && Array.isArray(options)) {
        const index = options.findIndex(option => String(option.id) === String(answers[0].id));
        if (index >= 0) {
          const selector = '.answer-container button';
          const available = items(selector).filter(({el}) => !el.matches(':disabled,[aria-disabled="true"]'));
          const expected = norm(options[index].value ?? options[index].label);
          const matches = available.filter(({el}) => expected ? norm(el.innerText) === expected : el.getAttribute('value') === String(index));
          if (matches.length === 1) return result('answer', key, {actions:[{type:'click',...target(selector,matches[0])},submit]});
          return result('waiting', key, {message:'Le choix attendu ne correspond pas encore à une option unique affichée dans 7Speaking.'});
        }
      }
      if (question.variant === 'fill' && Array.isArray(answers) && answers.length === 1 &&
        ['string','number'].includes(typeof answers[0]?.value)) {
        const selector = '.answer-container input:not([type="hidden"]), .answer-container textarea';
        const inputs = items(selector).filter(({el}) => !el.disabled && !el.readOnly && ['text','search','textarea'].includes(el.type));
        if (inputs.length !== 1) return result('waiting', key, {message:'Attente du champ de réponse éditable de 7Speaking.'});
        const input = inputs[0];
        const value = String(answers[0].value);
        const actions = input.el.value === value ? [] : [
          {type:'fill',field:0,...target(selector,input),value,expectedValue:input.el.value}
        ];
        return result('answer', key, {actions:[...actions,submit]});
      }
      return result('unsupported', key, {message:'Format de question 7Speaking non reconnu : ' + (question.variant || question.type || 'inconnu')});
    }

    if (title) {
      const id = route.match(/^\/(?:document|quiz\/news)\/(\d+)(?:\/|$)/)?.[1];
      if (id && !quiz) return result('quiz-data', 'quiz:' + id, {quizId:id});
      return result('waiting','question-data:' + title,{message:possible.size>1?
        'Plusieurs questions 7Speaking ont le même intitulé. Attente de la question active.' :
        'Les données du quiz ne correspondent pas encore à la question affichée.'});
    }
    const tabs = items('.appBarTabs__testTab').filter(({el}) => !el.matches(':disabled,[aria-disabled="true"]'));
    if (tabs.length === 1 && /^\/document\//.test(route)) return click('open-quiz', tabs[0], '.appBarTabs__testTab');
    return result('waiting', 'page', {message:'Ouvrez une activité ou un quiz 7Speaking dans Comet.'});
  }

  if (/^\/redirection\/?$/.test(route) && /connexion perdue/i.test(body)) {
    return result('blocked', 'session-expired', { message: 'Voltaire a fermé la session. Rouvrez l’entraînement depuis le portail Projet Voltaire.' });
  }
  if (/^\/evaluation(?:\/|$)/.test(route)) {
    const message = button(/^oui$/i)
      ? 'Cette évaluation attend votre confirmation dans Comet. Le chronomètre démarre après « Oui ».'
      : 'Ce format d’évaluation demande une intervention dans Comet.';
    return result('unsupported', 'initial-assessment', { message });
  }
  if (/souhaitez-vous commencer le test blanc/i.test(body) && button(/^oui$/i)) {
    return result('unsupported', 'mock-test-confirmation', {
      message: 'Le test blanc attend votre confirmation dans Comet. Le chronomètre démarre après « Oui ».'
    });
  }
  if(route==='/niveaux'){
    const starts=items(buttons).filter(x=>/^(commencer|continuer|reprendre)$/i.test((x.el.innerText||'').trim())&&!x.el.matches(':disabled,[aria-disabled="true"]'));
    if(starts.length!==1)return result('waiting','level-menu',{
      levelMenuLoading:starts.length===0,
      message:starts.length===0?'Chargement du niveau Voltaire à poursuivre…':'Plusieurs niveaux Voltaire sont proposés.'
    });
    let parent=starts[0].el.parentElement,context='';
    for(let n=0;parent&&parent!==document.body&&n<8;n++,parent=parent.parentElement){
      const text=(parent.innerText||'').trim();
      if(norm(text)!==norm(starts[0].el.innerText)){context=text;break;}
    }
    if(/validation|test blanc|évaluation/i.test(context))return result('unsupported','level-assessment',{message:'Le menu Voltaire propose une évaluation. Ce format doit être ouvert manuellement.'});
    return result('action','start-level:'+norm(context),{actions:[{type:'click',...target(buttons,starts[0]),...(context?{contextText:context}:{})}]});
  }
  if (!/\/exercice|\/entrainement/.test(route)) return result('waiting', 'page', { message: 'Ouvrez un entraînement Projet Voltaire dans Comet.' });
  // A rule notification can cover the correction and its Suivant button.
  const modalContent = '[data-testid="modal"] [data-testid="modal-wrapper"]';
  const ruleDialogs = items(modalContent).filter(({el}) => /^règle acquise$/im.test(el.innerText));
  if (ruleDialogs.length) {
    const dialog = ruleDialogs[0].el;
    const selector = modalContent + ' :is(' + buttons + ')';
    const controls = items(selector).filter(({el}) => dialog.contains(el) &&
      /^continuer$/i.test(el.innerText.trim()) && !el.matches(':disabled,[aria-disabled="true"]'));
    if (ruleDialogs.length !== 1 || controls.length !== 1) {
      return result('waiting', 'rule-earned-loading', {message:'Attente du bouton Continuer de la fenêtre « Règle acquise ».'});
    }
    return click('rule-earned:' + norm(dialog.innerText), controls[0], selector);
  }
  // Completion is a modal over the last question: handle it before old inputs,
  // disabled validators or next buttons underneath that modal.
  if(/vous avez réussi ce niveau/i.test(body)){
    const back=items(buttons).filter(x=>/^retour au menu$/i.test((x.el.innerText||'').trim())&&!x.el.matches(':disabled,[aria-disabled="true"]'));
    if(back.length!==1)return result('waiting','level-completion-loading',{message:'Niveau réussi. Attente du bouton de retour au menu…'});
    return click('level-completed',back[0],buttons,{levelCompleted:true});
  }
  if (/^(?:entraînement terminé|entrainement termine|session terminée|bilan de la session)[.!\s]*$/im.test(body)) {
    return result('done', 'results');
  }
  const nextButtons = items(buttons).filter(({el}) =>
    /^(suivant|continuer)$/i.test(el.innerText.trim()) && !el.matches(':disabled,[aria-disabled="true"]'));
  if (nextButtons.length) {
    const reachable = nextButtons.length === 1 ? nextButtons : nextButtons.filter(({el}) => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return hit && (el === hit || el.contains(hit));
    });
    if (reachable.length !== 1) return result('waiting','next-ambiguous',{
      message:'Attente du bouton Suivant ou Continuer de la correction Voltaire.'
    });
    // Consecutive corrections can share the same rule and button labels.
    // Include the exercise text at the beginning of the screen as well.
    return click('next:' + norm(body), reachable[0], buttons, {feedbackNext:true});
  }

  // Dictation reuses the exercise's sentence/corrections but renders native
  // inputs instead of clickable words. Read only the displayed inputs' fibers.
  if(/écrivez le ou les mots manquants|écoutez la phrase et écrivez/i.test(body)){
    const selector='input:not([type]),input[type="text"],textarea';
    const inputs=items(selector).filter(x=>!x.el.disabled&&!x.el.readOnly);
    if(!inputs.length)return result('waiting','dictation-loading');
    const frames=[];
    for(const item of inputs){
      const fiberKey=Object.keys(item.el).find(k=>k.startsWith('__reactFiber$'));
      let fiber=item.el[fiberKey],block=null,context=null;const seen=new Set();
      while(fiber&&!seen.has(fiber)&&seen.size<80){
        seen.add(fiber);const p=fiber.memoizedProps;
        if(p?.isDictation===true&&Number.isInteger(p.index)&&p.wordBlock&&Array.isArray(p.wordBlocks)&&!block)block=p;
        if(p?.isDictation===true&&p.exercise&&Array.isArray(p.wordBlocks)&&!context)context=p;
        fiber=fiber.return;
      }
      if(!block||!context)return result('waiting','dictation-data',{message:'Données de la dictée Voltaire non disponibles pour les champs affichés.'});
      if(block.alreadyAnswered||context.alreadyAnswered)return result('waiting','dictation-feedback');
      frames.push({item,block,context});
    }
    const ex=frames[0].context.exercise,blocks=frames[0].context.wordBlocks;
    const indexes=frames.map(f=>f.block.index),hidden=new Set(indexes);
    if(hidden.size!==frames.length||frames.some(f=>f.context.exercise.id!==ex.id||f.block.index<0||f.block.index>=blocks.length||
      norm(f.block.wordBlock.text)!==norm(blocks[f.block.index]?.text)||JSON.stringify(f.context.wordBlocks)!==JSON.stringify(blocks)))
      return result('unsupported','dictation-targets',{message:'Les champs de la dictée ne correspondent pas à un exercice unique.'});
    const variants=Array.isArray(ex.corrections)?ex.corrections:[];
    const candidates=variants.filter(parts=>Array.isArray(parts)&&parts.length===blocks.length&&parts.every((part,i)=>
      typeof part?.text==='string'&&(hidden.has(i)?part.text.trim()&&(!blocks[i].mistake||part.correction===true):norm(part.text)===norm(blocks[i].text))));
    const values=candidates.map(parts=>indexes.map(i=>parts[i].text));
    if(!values.length&&indexes.every(i=>!blocks[i].mistake&&typeof blocks[i].text==='string'&&blocks[i].text.trim()))values.push(indexes.map(i=>blocks[i].text));
    const distinct=[...new Map(values.map(value=>[JSON.stringify(value),value])).values()];
    if(distinct.length!==1)return result('unsupported','dictation-correction:'+ex.id,{message:'Correction explicite et unique de la dictée Voltaire introuvable. Aucune réponse envoyée.'});
    const validators=items(buttons).filter(x=>/^valider la réponse$/i.test((x.el.innerText||'').trim()));
    if(validators.length!==1)return result('waiting','dictation-validator');
    const key='dictation:'+ex.id+':'+norm(blocks.map(p=>p.text).join(' '));
    const actions=frames.flatMap((frame,i)=>frame.item.el.value===distinct[0][i]?[]:[{
      type:'fill',field:frame.block.index,...target(selector,frame.item),value:distinct[0][i],expectedValue:frame.item.el.value
    }]);
    actions.push({type:'click',submit:true,...target(buttons,validators[0])});
    return result('answer',key,{actions});
  }

  // Traverse only the displayed app's ancestors and hook values; cap both
  // depth and object count because React objects can contain cycles.
  const roots = items('div[tabindex="0"]');
  const exercises = new Map(); const currentExercises = new Map();
  const exerciseKey = exercise => String(exercise.id ?? JSON.stringify(exercise.sentence || exercise.columns));
  const visited = new WeakSet(); let budget = 12000;
  const scan = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || value instanceof Element || depth > 12 || visited.has(value) || --budget < 0) return;
    visited.add(value);
    if (Array.isArray(value)) { for (const item of value.slice(0, 500)) scan(item, depth + 1); return; }
    if ((Array.isArray(value.sentence) || Array.isArray(value.columns)) && value.type) exercises.set(exerciseKey(value), value);
    for (const name of Object.keys(value)) {
      if (['return', 'child', 'sibling', 'stateNode', '_owner'].includes(name)) continue;
      try { scan(value[name], depth + 1); } catch {}
    }
  };
  for (const { el } of roots.slice(0, 80)) {
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
    let fiber = el[key]; const seen = new Set();
    while (fiber && !seen.has(fiber) && seen.size < 80) {
      seen.add(fiber);
      const current = fiber.memoizedProps?.exercise;
      if (current?.type && Array.isArray(current.sentence)) currentExercises.set(exerciseKey(current), current);
      scan(fiber.memoizedState);
      scan(fiber.memoizedProps);
      fiber = fiber.return;
    }
  }
  if (/cliquer\s*\/\s*déposer/i.test(body)) {
    const zones = items('.r-vacyoi').sort((a,b) => a.el.getBoundingClientRect().left-b.el.getBoundingClientRect().left);
    const selector = '[data-testid="html"], div[tabindex="0"]';
    const cards = items(selector).filter(x => !x.el.querySelector('svg') && norm(x.el.innerText).length < 200 && !x.el.closest('.r-vacyoi'));
    const matches = [...exercises.values()].filter(ex => ex.type === 'drag_and_drop' && ex.columns?.length === zones.length &&
      ex.columns.every((col,index) => norm(zones[index].el.innerText).includes(norm(col.instruction))) &&
      ex.columns.some(col => col.words?.some(word => cards.some(c => norm(c.el.innerText) === norm(word)) || zones.some(z=>norm(z.el.innerText).includes(norm(word))))));
    if (matches.length !== 1) return result('waiting', 'tableau-data');
    const ex = matches[0];
    // Match column headings explicitly; position alone is insufficient.
    for (let column=0; column<ex.columns.length; column++) {
      const col = ex.columns[column];
      if (!norm(zones[column].el.innerText).includes(norm(col.instruction))) return result('unsupported', 'tableau-columns', {message:'Colonnes Voltaire non identifiées sans ambiguïté.'});
      for (const word of col.words || []) {
        const card = cards.filter(c => norm(c.el.innerText) === norm(word));
        if (card.length === 1) return result('action', 'tableau:' + ex.id + ':' + norm(word), {actions:[
          {type:'click',...target(selector,card[0])}, {type:'click',...target('.r-vacyoi',zones[column])}
        ]});
      }
    }
    const validate = button(/^valider$/i);
    if (validate) return result('answer','tableau:'+ex.id+':validate',{actions:[{type:'click',...target(buttons,validate)}]});
    return result('waiting','tableau-validation');
  }
  const leafRoots = roots.filter(item => !roots.some(other => other !== item && item.el.contains(other.el)));
  const words = leafRoots.filter(({el}) => {
    const text = norm(el.innerText);
    return text && text.length < 100 && !el.querySelector('svg') &&
      !/^(?:il n'y a pas de faute|pas de faute|coup de pouce|retour au menu|suivant|continuer|valider)$/.test(text);
  });

  // Preserve glyphs and order. The site lays out spaces as separate flex
  // elements, some of which are not part of the focusable word's text.
  const sentenceNorm = value => norm(value).normalize('NFC').replace(/[\u200B\uFEFF]/g, '')
    .replace(/\s+([.,;:!?»)\]])/g, '$1').replace(/([(«\[])\s+/g, '$1')
    .replace(/\s*'\s*/g, "'").replace(/\s*([-\u2010\u2011])\s*/g, '$1');
  const compact = value => sentenceNorm(value).replace(/\s/g, '');
  const renderParts = parts => parts.map((part, i) =>
    (i && !parts[i-1].noSpaceAfter ? ' ' : '') + (part.before || '') + part.text + (part.after || '')).join('');
  const rendered = words.map(({el}) => el.innerText);
  const sentence = sentenceNorm(rendered.join(' '));
  const candidates = [...new Map([...exercises, ...currentExercises]).values()].filter(ex =>
    ['click_on_mistake', 'click_on_word'].includes(ex.type) && Array.isArray(ex.sentence));
  const matching = (compare, expected) => {
    const matches = candidates.filter(ex => compare(renderParts(ex.sentence)) === expected);
    const active = matches.filter(ex => currentExercises.has(exerciseKey(ex)));
    return active.length ? active : matches;
  };
  let compare = sentenceNorm;
  let matches = matching(compare, sentence);
  if (!matches.length && sentence) {
    compare = compact;
    matches = matching(compare, compact(sentence));
  }
  if (matches.length !== 1) {
    const message = matches.length > 1 ? 'Plusieurs exercices Voltaire correspondent à la phrase affichée.'
      : candidates.length ? 'La phrase affichée ne correspond à aucun exercice Voltaire chargé.'
      : 'Les données de la phrase Voltaire ne sont pas encore disponibles.';
    return result('waiting', 'sentence:' + sentence, { message });
  }
  const ex = matches[0]; const key = 'question:' + ex.id + ':' + sentence;
  let selected;
  if (ex.type === 'click_on_mistake' && ex.hasMistake === false) {
    const selector = 'div[tabindex="0"], button, [data-testid="button"], [role="button"]';
    const candidates = items(selector).filter(x => /pas de faute/.test(norm(x.el.innerText)) && norm(x.el.innerText).length < 35);
    // React Native may expose both the focusable wrapper and its button.
    const choices=candidates.filter(x=>!candidates.some(other=>other!==x&&x.el.contains(other.el)));
    if (choices.length === 1) selected = {type:'click',...target(selector,choices[0])};
  } else {
    const partIndex = ex.sentence.findIndex(p => ex.type === 'click_on_word' ? p.clue : p.mistake);
    // A marked part may contain several independently clickable words. Match
    // its complete text plus both surrounding spans, including punctuation.
    const part = ex.sentence[partIndex];
    if(part){
      const prefix=compare(renderParts(ex.sentence.slice(0,partIndex))+
        (partIndex&&!ex.sentence[partIndex-1].noSpaceAfter?' ':'')+(part.before||''));
      const suffix=compare((part.after||'')+(!part.noSpaceAfter&&partIndex<ex.sentence.length-1?' ':'')+
        renderParts(ex.sentence.slice(partIndex+1)));
      const marked=compare(part.text),ranges=[];
      for(let start=0;start<words.length;start++){
        if(compare(rendered.slice(0,start).join(' '))!==prefix)continue;
        for(let end=start+1;end<=words.length;end++){
          const text=compare(rendered.slice(start,end).join(' '));
          if(text.length>marked.length)break;
          if(text===marked&&compare(rendered.slice(end).join(' '))===suffix)ranges.push({start,end});
        }
      }
      if(ranges.length===1)selected = {type:'click',...target('div[tabindex="0"]',words[ranges[0].start])};
    }
  }
  if (selected) return result('answer', key, {actions:[selected]});
  return result('unsupported', key, {message:'Réponse Voltaire impossible à cibler sans ambiguïté.',
    ...(diagnostics?{details:{type:ex.type,hasMistake:ex.hasMistake,parts:ex.sentence.map(p=>({text:p.text,mistake:p.mistake,clue:p.clue})),words:words.map(w=>w.el.innerText)}}:{})});
}

async function fetchSevenQuiz(id) {
  if (!/^\d+$/.test(id) || location.hostname !== 'user.7speaking.com') throw new Error('Quiz 7Speaking invalide.');
  const session = localStorage.getItem('sessionId');
  if (!session) throw new Error('Connectez-vous à 7Speaking dans Comet.');
  const url = new URL('https://platform.7speaking.com/apiws/quiz.cfc');
  url.search = new URLSearchParams({ sessionId: session, LI:'FRE', languagetaught:'ENG', method:'getquiz', typesource:'news', sourceid:id }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Lecture du quiz refusée (HTTP ' + response.status + '). Aucune nouvelle tentative automatique.');
  const {payload}=await response.json();
  if(!Array.isArray(payload?.questions?.data)){
    throw new Error('7Speaking a renvoyé un quiz sans liste de questions.');
  }
  return payload;
}
async function applyLearningAction(page, action, { checkpoint = async () => {} } = {}) {
  const timeout = 5000;
  const locator = page.locator(action.selector).nth(action.index);
  await locator.waitFor({ state: 'visible', timeout });
  const control = await locator.elementHandle({ timeout });
  try {
    await checkpoint();
    await control.evaluate((el, expected) => {
      const changed = !el.isConnected || !el.getClientRects().length ||
        el.closest('[hidden],[aria-hidden="true"],[inert]') ||
        (el.innerText || el.textContent || '').trim() !== expected.text ||
        Object.hasOwn(expected, 'valueAttribute') && el.getAttribute('value') !== expected.valueAttribute;
      if (expected.type === 'fill') {
        if (changed || el.disabled || el.readOnly ||
          Object.hasOwn(expected, 'expectedValue') && el.value !== expected.expectedValue) {
          throw new Error('Champ modifié avant la saisie.');
        }
        return;
      }
      if (changed) throw new Error('Cible modifiée avant le clic.');
      if (expected.contextText) {
        let parent = el.parentElement;
        for (let depth = 0; parent && depth < 8; depth++, parent = parent.parentElement) {
          if ((parent.innerText || parent.textContent || '').trim() === expected.contextText) return;
        }
        throw new Error('Le module a changé avant le clic.');
      }
    }, action);

    await checkpoint();
    if (action.type === 'fill') {
      // Use browser editing events and commit on blur for controlled inputs.
      await control.fill(action.value, { timeout });
      await control.evaluate(el => el.blur());
      // The loop rereads all fields before submitting, including a replacement
      // created by the application's input or blur handler.
      const accepted = await control.evaluate((el, value) => !el.isConnected || el.value === value, action.value);
      if (!accepted) throw new Error("Le champ n'a pas conservé la saisie. Validation annulée.");
      return;
    }
    await control.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
    // The background tab can throttle the animation frames used by
    // ElementHandle.click(). Verify the hit target and issue one mouse click.
    await pointerClick(page, control, { timeout, steps: 1, checkpoint, alreadyScrolled: true });
  } finally {
    await control.dispose().catch(() => {});
  }
}
module.exports = { readLearningPage, fetchSevenQuiz, applyLearningAction };
