'use strict';
const { pointerClick } = require('./pointer-action.cjs');

// Executed in the page, without timers, prototype patches or React writes.
// DOM/React shapes were reviewed in the repositories listed in THIRD-PARTY.md.
function readLearningPage({ provider, quiz = null, diagnostics = false, timedAssessment, assessmentInProgress }) {
  const decoder = document.createElement('textarea');
  const norm = value => {
    const source = String(value || '');
    decoder.innerHTML = source.replace(/<[^>]*>/g, '');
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
    const tabSelector = '.appBarTabs__testTab, button, [role="tab"], [role="button"]';
    const studyTabs = items(tabSelector).filter(({ el }) =>
      /^(?:test de compréhension|comprehension test)$/.test(norm(el.getAttribute('aria-label') || el.innerText)));
    if (/^\/(?:document|professional-survival-kit)(?:\/|$)/.test(route) || studyTabs.length) {
      const controls = items(buttons);
      const headings = items('h1,h2,h3,h4,[role="heading"],strong,p,div,span');
      const available = ({ el }) => !el.matches(':disabled') && !el.closest('[aria-disabled="true"]');
      const label = ({ el }) => norm(el.innerText?.trim() || el.getAttribute('aria-label') ||
        el.getAttribute('title') || el.querySelector('svg title')?.textContent || el.getAttribute('data-action'));
      const rank = (heading, item) => {
        const name = label(item);
        if (heading === "votre interface d'étude") return /^(?:démarrer|commencer|start)$/.test(name) ? 1 : 0;
        if (/^(?:fermer(?: le (?:guide|tutoriel|diaporama))?|close(?: (?:tour|guide))?|[×✕✖])$/.test(name)) return 3;
        if (/^(?:ignorer|passer|skip|terminer|done|last)$/.test(name)) return 2;
        return /^(?:suivant|next|continuer|continue)$/.test(name) ? 1 : 0;
      };
      const panels = new Map();
      for (const { el } of headings) {
        const heading = norm(el.innerText);
        if (heading !== "votre interface d'étude" && heading !== 'quelques précieux conseils') continue;
        for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
          const scoped = controls.filter(item => box.contains(item.el));
          // Never climb out of a guide into the underlying study interface.
          if (studyTabs.some(item => box.contains(item.el))) break;
          const relevant = scoped.filter(item => rank(heading, item));
          if (relevant.length || box.matches('[role="dialog"],dialog,[data-tour-elem="popover"]')) {
            panels.set(box, { heading, relevant });
            break;
          }
        }
      }
      if (panels.size) {
        const candidates = new Map();
        for (const [box, { heading, relevant }] of panels) {
          for (const item of relevant.filter(available)) {
            candidates.set(item.el, { box, item, rank: rank(heading, item) });
          }
        }
        const ordered = [...candidates.values()].sort((a, b) => b.rank - a.rank);
        // During the handoff the outgoing guide can still be mounted. The
        // overlay actually receiving pointer input identifies the active guide.
        const reachable = ordered.filter(({ item }) => {
          const rect = item.el.getBoundingClientRect();
          return item.el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
        const choices = reachable.length ? reachable : ordered;
        const chosen = choices[0];
        if (chosen && choices[1]?.rank !== chosen.rank) {
          const { box, item } = chosen;
          return result('action', 'study-guide:' + norm(box.innerText) + ':' + label(item), {
            actions: [{
              type: 'click', ...target(buttons, item), contextText: box.innerText.trim(),
              ...(item.el.hasAttribute('aria-label') ? { ariaLabel: item.el.getAttribute('aria-label') } : {}),
              ...(item.el.hasAttribute('title') ? { targetTitle: item.el.getAttribute('title') } : {}),
              ...(item.el.hasAttribute('data-action') ? { dataAction: item.el.getAttribute('data-action') } : {})
            }]
          });
        }
        return result('waiting', 'study-guide-loading', { message: 'Attente d’une commande accessible dans le guide d’étude 7Speaking.' });
      }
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
    if (title && next.length > 1) return result('waiting','next-ambiguous',{message:'Plusieurs boutons Suivant ou Continuer sont visibles dans le quiz 7Speaking.'});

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
      if (question.variant === 'choice' && Array.isArray(answers) && answers.length > 1 && Array.isArray(options)) {
        const selector = '.answer-container :is(button,[role="checkbox"],input[type="checkbox"])';
        const controls = items(selector).filter(({ el }) => !el.matches(':disabled,[aria-disabled="true"]'));
        const required = new Set(answers.map(answer => String(answer?.id ?? '')));
        const optionIds = new Set(options.map(option => String(option?.id ?? '')));
        if (required.has('') || optionIds.has('') || required.size !== answers.length ||
          optionIds.size !== options.length || [...required].some(id => !optionIds.has(id))) {
          return result('unsupported', key, { message: 'Identifiants de réponse multiple 7Speaking incomplets.' });
        }
        if (controls.length !== options.length) {
          return result('waiting', key, { message: 'Attente de l’affichage complet des choix 7Speaking.' });
        }
        const used = new Set();
        const actions = [];
        for (const [index, option] of options.entries()) {
          const label = norm(option.value ?? option.label);
          const matches = controls.filter(({ el }) => label
            ? norm(el.innerText || el.getAttribute('aria-label') || el.labels?.[0]?.innerText) === label
            : el.getAttribute('value') === String(index));
          const item = matches[0];
          if (matches.length !== 1 || used.has(item.el)) {
            return result('waiting', key, { message: 'Les cases 7Speaking ne correspondent pas aux choix attendus.' });
          }
          used.add(item.el);
          const el = item.el;
          const checked = el.matches('input[type="checkbox"]') ? String(el.checked)
            : el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');
          if (checked !== 'true' && checked !== 'false') {
            return result('unsupported', key, { message: 'L’état des cases 7Speaking ne peut pas être vérifié.' });
          }
          const selectionId = String(option.id);
          const selected = required.has(selectionId);
          if ((checked === 'true') !== selected) actions.push({ type: 'click', ...target(selector, item), selectionId, selected, previousSelection: checked });
        }
        return result('answer', key, { actions: [...actions, submit] });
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
    if (studyTabs.length === 1 && !studyTabs[0].el.matches(':disabled,[aria-disabled="true"]') &&
      studyTabs[0].el.getAttribute('aria-selected') !== 'true') {
      return click('open-quiz', studyTabs[0], tabSelector);
    }
    if (items('.cky-btn-reject').length) {
      return result('waiting', 'cookie-preferences', { message: '7Speaking attend vos préférences de cookies dans Comet.' });
    }
    if (/^\/workshop\/linguistic-content\/grammar\/sheet\/\d+(?:\/|$)/.test(route)) {
      if (items('main,article,h1,h2,[role="main"]').some(({ el }) => el.innerText.trim().length > 20)) {
        return result('unsupported', 'grammar-sheet', {
          message: 'La fiche de grammaire 7Speaking est ouverte. Aucun exercice compatible n’a été identifié sur cet écran.'
        });
      }
      return result('waiting', 'grammar-loading', { message: 'La fiche de grammaire 7Speaking n’a pas fini de se charger.' });
    }
    if (/^\/professional-survival-kit\/\d+(?:\/|$)/.test(route)) {
      return result('waiting', 'professional-loading', { message: 'Attente du test de compréhension du module d’anglais professionnel 7Speaking.' });
    }
    return result('waiting', 'page', {message:'Ouvrez une activité ou un quiz 7Speaking dans Comet.'});
  }

  if (/^\/redirection\/?$/.test(route) && /connexion perdue/i.test(body)) {
    return result('blocked', 'session-expired', { message: 'Voltaire a fermé la session. Rouvrez l’entraînement depuis le portail Projet Voltaire.' });
  }
  const evaluationPage = /^\/evaluation(?:\/|$)/.test(route);
  const assessmentPrompt = evaluationPage && /souhaitez-vous (?:lancer|commencer|démarrer) l'évaluation/i.test(norm(body))
    ? 'initial-assessment' : /souhaitez-vous commencer le test blanc/i.test(norm(body)) ? 'mock-test' : null;
  if (assessmentPrompt) {
    const confirms = items(buttons).filter(({ el }) => /^oui$/i.test(el.innerText.trim()) &&
      !el.matches(':disabled,[aria-disabled="true"]'));
    if (timedAssessment === assessmentPrompt && confirms.length === 1) {
      return click('start-timed-' + assessmentPrompt, confirms[0]);
    }
    const reason = assessmentPrompt === 'mock-test' ? 'mock-test-confirmation' : 'initial-assessment';
    return result('unsupported', reason, {
      message: 'Cette tentative attend votre confirmation dans Comet. Le chronomètre démarre après « Oui ».'
    });
  }
  if ((evaluationPage || timedAssessment) && /^(?:fin de l[’']évaluation|l[’']évaluation est terminée)[.!\s]*$/im.test(body)) {
    return result('done', 'assessment-results');
  }
  if(route==='/niveaux'){
    if (timedAssessment === 'mock-test' && assessmentInProgress &&
        /^dernier score\s*:\s*\d+(?:[,.]\d+)?\s*%\s*$/im.test(body) &&
        button(/^voir le détail de mes tests blancs$/i)) {
      return result('done', 'mock-test-results');
    }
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
  if (!evaluationPage && !/\/exercice|\/entrainement/.test(route)) return result('waiting', 'page', { message: 'Ouvrez un entraînement Projet Voltaire dans Comet.' });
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
  if (/^(?:entraînement terminé|entrainement termine|session terminée|bilan de la session)[.!\s]*$/im.test(body) ||
      (evaluationPage || timedAssessment) && /^(?:évaluation terminée|test blanc terminé|bilan de l[’']évaluation|résultats du test blanc)[.!\s]*$/im.test(body)) {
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
  const activeEvaluation = (controls, type) => {
    const active = new Map();
    for (const { el } of controls) {
      let fiber = el[Object.keys(el).find(key => key.startsWith('__reactFiber$'))];
      for (let depth = 0; fiber && depth < 80; depth++, fiber = fiber.return) {
        const exercise = fiber.memoizedProps?.exercise;
        if (exercise?.type === type && exercise.id != null) {
          active.set(exercise.id, exercise);
          break;
        }
      }
    }
    return active.size === 1 ? active.values().next().value : null;
  };
  if (/mot ou le groupe de mots dont le sens est le plus proche/i.test(body)) {
    const selector = 'div[tabindex="0"]';
    const exercise = activeEvaluation(roots, 'pick_out_nearest');
    if (!exercise || !Array.isArray(exercise.words)) {
      return result('waiting', 'vocabulary-loading', {message:'Attente des choix de vocabulaire de l’évaluation.'});
    }
    const instruction = norm(exercise.instructionWord);
    const expected = exercise.words.filter(word => word?.isAnswer === true);
    const answer = expected.length === 1 ? norm(expected[0].text) : '';
    const choices = answer && answer !== instruction ? roots.filter(({el}) => norm(el.innerText) === answer) : [];
    if (instruction && norm(body).includes(instruction) && choices.length === 1) {
      return result('answer', 'nearest:' + exercise.id, {actions:[{type:'click',...target(selector,choices[0])}]});
    }
    return result('unsupported', 'nearest:' + exercise.id, {message:'Le choix de vocabulaire de l’évaluation ne peut pas être ciblé sans ambiguïté.'});
  }
  if (/cliquez sur l'anomalie identifiée/i.test(norm(body))) {
    const exercise = activeEvaluation(roots, 'email_pick_out_one');
    if (!exercise || !Array.isArray(exercise.options)) {
      return result('waiting', 'email-choice-loading', {message:'Attente des choix du courriel affiché.'});
    }
    const key = 'email-choice:' + exercise.id;
    const expected = exercise.options.filter(option => option?.isAnswer === true);
    const answer = expected.length === 1 ? norm(expected[0].text) : '';
    const choices = answer ? roots.filter(({el}) => norm(el.innerText) === answer) : [];
    if (choices.length === 1) return result('answer', key, {actions:[{type:'click',...target('div[tabindex="0"]',choices[0])}]});
    return result('unsupported', key, {message:'Le choix du courriel ne peut pas être ciblé sans ambiguïté.'});
  }
  if (/carré de choix/i.test(body)) {
    const exercise = activeEvaluation(roots, 'pick_out_one');
    if (!exercise || !Array.isArray(exercise.words)) {
      return result('waiting', 'square-choice-loading', {message:'Attente du carré de choix de l’évaluation.'});
    }
    const key = 'square-choice:' + exercise.id;
    const title = norm(exercise.sentence);
    const expected = exercise.words.filter(word => word?.isAnswer === true);
    const answer = expected.length === 1 ? norm(expected[0].text) : '';
    const choices = answer ? roots.filter(({el}) => norm(el.innerText) === answer) : [];
    if (title && norm(body).includes(title) && choices.length === 1) {
      return result('answer', key, {actions:[{type:'click',...target('div[tabindex="0"]',choices[0])}]});
    }
    return result('unsupported', key, {message:'Le carré de choix ne peut pas être ciblé sans ambiguïté.'});
  }
  if (/ce courriel professionnel va être envoyé/i.test(body)) {
    const selector = 'span[data-testid="span"][tabindex="0"]';
    const spans = items(selector);
    const controls = items(buttons);
    const exercise = activeEvaluation([...spans, ...controls, ...roots], 'click_on_email');
    if (!exercise?.emailContent) return result('waiting', 'email-loading', {message:'Attente des données du courriel affiché.'});
    const key = 'email:' + exercise.id;
    if (exercise.hasMistake === false) {
      const candidates = controls.filter(({el}) => /^envoyer \(il n'y a pas de faute\)$/.test(norm(el.innerText)));
      const send = candidates.filter(item => !candidates.some(other => other !== item && item.el.contains(other.el)));
      if (send.length === 1) {
        if (send[0].el.matches(':disabled,[aria-disabled="true"]')) {
          return result('waiting', key, {message:'Attente du bouton Envoyer ou du bilan du courriel.'});
        }
        return result('answer', key, {actions:[{type:'click',...target(buttons,send[0]),emailTarget:'send'}]});
      }
    } else if (exercise.hasMistake === true) {
      const labels = {from:'de', to:'à', cc:'cc', cci:'cci', object:'objet', attachment:'pj'};
      for (const [field, parts] of [['body', exercise.emailContent.body], ...Object.entries(exercise.emailContent.header || {})]) {
        if (!Array.isArray(parts)) continue;
        for (const part of parts) {
          if (part?.mistake !== true || typeof part.text !== 'string') continue;
          const marked = norm(part.text);
          const label = labels[field];
          const matches = spans.filter(({el}) => {
            const text = norm(el.innerText);
            if (marked ? text !== marked : !label || !/^_+$/.test(text)) return false;
            if (!label) return Boolean(marked);
            let row = el.parentElement;
            for (let depth = 0; row && depth < 6; depth++, row = row.parentElement) {
              const rendered = norm(row.innerText);
              if (!rendered.startsWith(label + ' :')) continue;
              const headerFields = (row.innerText || '').split(/\n/).filter(line => /^(?:de|à|cc|cci|objet|pj)\s*:/i.test(line.trim()));
              return headerFields.length === 1;
            }
            return false;
          });
          if (matches.length === 1) return result('answer', key, {actions:[{type:'click',...target(selector,matches[0]),emailTarget:field}]});
        }
      }
    }
    return result('unsupported', key, {message:'La réponse de ce courriel ne peut pas être ciblée sans ambiguïté.'});
  }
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
  const isBoard = /cliquer\s*\/\s*déposer/i.test(body);
  const cardSelector = '[data-testid="html"], [tabindex="0"], button, [role="button"], [draggable="true"]';
  const dataRoots = isBoard ? items(cardSelector) : roots;
  for (const { el } of dataRoots.slice(0, 120)) {
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
    let fiber = el[key]; const seen = new Set();
    while (fiber && !seen.has(fiber) && seen.size < 80) {
      seen.add(fiber);
      const current = fiber.memoizedProps?.exercise;
      if (current?.type && (Array.isArray(current.sentence) || Array.isArray(current.columns))) currentExercises.set(exerciseKey(current), current);
      scan(fiber.memoizedState);
      scan(fiber.memoizedProps);
      fiber = fiber.return;
    }
  }
  if (isBoard) {
    const zoneSelector = 'div,span,section,header,label,h2,h3,h4,[role="group"],[data-testid]';
    const headingLabel = value => norm(value).replace(/[–—−‑‐]/g, '-').replace(/\s*-\s*/g, '-');
    const zoneItems = items(zoneSelector);
    const cardItems = items(cardSelector);
    const labels = (list, normalize = norm) => {
      const map = new Map();
      for (const item of list) {
        const label = normalize(item.el.innerText);
        if (!label || label.length > 200) continue;
        if (!map.has(label)) map.set(label, []);
        map.get(label).push(item);
      }
      return map;
    };
    const zoneLabels = labels(zoneItems, headingLabel);
    const cardLabels = labels(cardItems);
    const leafMatches = (map, label) => {
      const exact = map.get(label) || [];
      return exact.filter(item => !exact.some(other => other !== item && item.el.contains(other.el)));
    };
    const cardMatches = (label, zones) => {
      const exact = leafMatches(cardLabels, label).filter(({el}) => !zones.some(zone => zone.el.contains(el)));
      if (exact.length < 2) return exact;
      const actionable = exact.filter(({el}) => {
        for (let node = el, depth = 0; node && depth < 5; node = node.parentElement, depth++) {
          const key = Object.keys(node).find(property => property.startsWith('__reactProps$'));
          if (typeof node[key]?.onClick === 'function') return true;
          if (norm(node.innerText) !== label) break;
        }
        return false;
      });
      if (actionable.length === 1) return actionable;
      return exact.filter(({el}) => {
        const rect = el.getBoundingClientRect();
        const point = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return el.contains(point);
      });
    };
    const tokens = (zone, label) => leafMatches(cardLabels, label).filter(({el}) => zone.el.contains(el));
    const hasCard = (zones, word) => zones.some(zone => tokens(zone, word).length) || cardMatches(word, zones).length === 1;
    const findZone = heading => {
      const explicit = zoneItems.filter(({el}) => el.matches('.r-vacyoi,[data-dropzone],[data-droppable-id]'));
      const headings = leafMatches(zoneLabels, heading);
      const labelled = explicit.filter(({el}) => headingLabel(el.getAttribute('aria-label')) === heading ||
         headingLabel([...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(' ')) === heading ||
         headings.some(item => el.contains(item.el)));
      if (labelled.length) return labelled.length === 1 ? labelled[0] : null;
      const adjacent = explicit.filter(({el}) => headings.some(item => el.previousElementSibling?.contains(item.el)));
      if (adjacent.length === 1) return adjacent[0];
      const candidates = new Set();
      for (const {el} of leafMatches(zoneLabels, heading)) {
        for (let title = el; title && headingLabel(title.innerText) === heading; title = title.parentElement) {
          const sibling = title.nextElementSibling;
          if (!sibling || !visible(sibling) || sibling.getBoundingClientRect().height < 48) {
            const row = title.parentElement;
            const nextRow = row?.nextElementSibling;
            if (!nextRow || row.childElementCount < 2 || row.childElementCount !== nextRow.childElementCount) continue;
            const index = [...row.children].indexOf(title);
            const zone = nextRow.children[index];
            const headingRect = title.getBoundingClientRect();
            const rect = zone.getBoundingClientRect();
            const center = headingRect.left + headingRect.width / 2;
            if (visible(zone) && rect.height >= 48 && rect.width >= 64 && rect.top >= headingRect.bottom - 4 &&
                center >= rect.left && center <= rect.right) {
              const targets = explicit.filter(({el}) => zone === el || zone.contains(el));
              if (targets.length < 2) candidates.add(targets[0]?.el || zone);
            }
            continue;
          }
          const rect = sibling.getBoundingClientRect();
          const titleRect = title.getBoundingClientRect();
          if (rect.height >= 48 && rect.width >= 64 && rect.top >= titleRect.bottom - 4 &&
              rect.left <= titleRect.right && rect.right >= titleRect.left) {
            candidates.add(sibling);
            break;
          }
        }
      }
      return candidates.size === 1 ? zoneItems.find(item => candidates.has(item.el)) : null;
    };
    const layouts = [...exercises.values()].flatMap(ex => {
      if (ex.type !== 'drag_and_drop' || !Array.isArray(ex.columns) || ex.columns.length < 2) return [];
      const zones = ex.columns.map(col => findZone(headingLabel(col.instruction)));
      if (zones.some(zone => !zone) || new Set(zones).size !== zones.length) return [];
      const dictionary = ex.columns.flatMap((col, column) => (Array.isArray(col.words) ? col.words : []).map(word => ({ word: norm(typeof word === 'string' ? word : word?.text), column })));
      const expected = dictionary.filter(({word}) => word && hasCard(zones, word));
      const displayed = Number.isInteger(ex.displayCount) && ex.displayCount > 0 ? ex.displayCount : dictionary.length;
      if (!expected.length || expected.length !== displayed || new Set(expected.map(item => item.word)).size !== expected.length) return [];
      return [{ex, zones, expected}];
    });
    const active = layouts.filter(({ex}) => currentExercises.has(exerciseKey(ex)));
    const candidates = active.length ? active : layouts;
    if (!candidates.length) {
      // These two boards can render all their controls before exposing the
      // active React exercise. Require the exact prompt, headings and cards.
      const boards = [
        { prompt: 'classer ces noms selon leur nombre', columns: [
          { instruction:'noms au singulier', words:['chance'] },
          { instruction:'noms au pluriel', words:['bateaux','personnes','retrouvailles'] }
        ] },
        { prompt: 'classer les mots selon leur pluriel', columns: [
          { instruction:'pluriel en-ails', words:['épouvantail'] },
          { instruction:'pluriel en-aux', words:['soupirail','vantail','corail'] }
        ] }
      ];
      for (const {prompt,columns} of boards) {
        if (!norm(body).includes(prompt)) continue;
        const zones = columns.map(col => findZone(col.instruction));
        if (zones.some(zone => !zone) || new Set(zones).size !== zones.length) continue;
        const expected = columns.flatMap((col, column) => col.words.map(word => ({word,column})));
        if (expected.some(({word}) => !hasCard(zones, word))) continue;
        candidates.push({ex:{id:prompt,columns},zones,expected});
      }
    }
    if (candidates.length !== 1) return result('waiting', 'tableau-data', { message: 'Tableau Voltaire non reconnu sans ambiguïté. Vérifiez les cartes et leurs colonnes dans Comet.' });
    const {ex, zones, expected} = candidates[0];
    const key = 'tableau:' + exerciseKey(ex);
    for (const {word, column} of expected) {
      const placed = zones.findIndex(zone => tokens(zone, word).length);
      if (placed === column) continue;
      if (placed !== -1) return result('unsupported', key, { message: 'Une carte se trouve dans une autre colonne. Corrigez sa position dans Comet avant de reprendre.' });
      const [card] = cardMatches(word, zones);
      return result('action', key + ':' + word, {actions:[
        {type:'click',...target(cardSelector,card)}, {type:'click',...target(zoneSelector,zones[column]), tableauColumn: headingLabel(ex.columns[column].instruction)}
      ]});
    }
    const validate = button(/^valider$/i);
    if (validate) return result('answer',key+':validate',{actions:[{type:'click',...target(buttons,validate)}]});
    return result('waiting',key+':validation');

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
function isUnsentLearningAction(error) {
  return ['TARGET_NOT_REACHABLE', 'LEARNING_TARGET_CHANGED'].includes(error?.code);
}

async function applyLearningAction(page, action, { checkpoint = async () => {}, requireVisibleTab = false, activateInBackground = false } = {}) {
  const timeout = 5000;
  const locator = page.locator(action.selector).nth(action.index);
  let control;
  try {
    await locator.waitFor({ state: 'visible', timeout });
    control = await locator.elementHandle({ timeout });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    throw Object.assign(new Error('La commande attendue ne s’affiche pas.', { cause: error }), { code: 'LEARNING_TARGET_CHANGED' });
  }
  try {
    const verify = async () => {
      const reason = await control.evaluate((el, { expected, requireVisibleTab }) => {
        if (requireVisibleTab && document.visibilityState === 'hidden') return 'L’onglet du catalogue est passé en arrière-plan.';
        const changed = !el.isConnected || !el.getClientRects().length ||
          el.closest('[hidden],[aria-hidden="true"],[inert]') ||
          (el.innerText || el.textContent || '').trim() !== expected.text ||
          Object.hasOwn(expected, 'valueAttribute') && el.getAttribute('value') !== expected.valueAttribute ||
          Object.hasOwn(expected, 'ariaLabel') && el.getAttribute('aria-label') !== expected.ariaLabel ||
          Object.hasOwn(expected, 'targetTitle') && el.getAttribute('title') !== expected.targetTitle ||
          Object.hasOwn(expected, 'dataAction') && el.getAttribute('data-action') !== expected.dataAction;
        if (expected.type === 'fill') {
          if (changed || el.disabled || el.readOnly ||
            Object.hasOwn(expected, 'expectedValue') && el.value !== expected.expectedValue) {
            return 'Champ modifié avant la saisie.';
          }
          return;
        }
        if (changed) return 'Cible modifiée avant le clic.';
        if (expected.tableauColumn) {
          const label = value => String(value || '').replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()
            .replace(/[–—−‑‐]/g, '-').replace(/\s*-\s*/g, '-');
          const ownText = [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(' ');
          const labels = [el.getAttribute('aria-label'), ownText, el.previousElementSibling?.innerText,
            ...Array.from(el.children, child => child.innerText)];
          for (let column = el, depth = 0; column?.parentElement && depth < 3; column = column.parentElement, depth++) {
            const row = column.parentElement;
            const headings = row.previousElementSibling;
            if (row.childElementCount > 1 && headings?.childElementCount === row.childElementCount) {
              labels.push(headings.children[[...row.children].indexOf(column)]?.innerText);
            }
          }
          if (!labels.some(text => label(text) === expected.tableauColumn)) return 'La colonne du tableau a changé.';
        }
        if (expected.selectionId != null) {
          const checked = el.matches('input[type="checkbox"]') ? String(el.checked)
            : el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');
          if (checked !== expected.previousSelection) return 'La sélection a changé avant le clic.';
        }
        if (expected.contextText) {
          let parent = el.parentElement;
          for (let depth = 0; parent && depth < 8; depth++, parent = parent.parentElement) {
            if ((parent.innerText || parent.textContent || '').trim() === expected.contextText) return;
          }
          return 'Le module a changé avant le clic.';
        }
      }, { expected: action, requireVisibleTab });
      if (reason) throw Object.assign(new Error(reason), { code: 'LEARNING_TARGET_CHANGED' });
    };
    await checkpoint();
    await verify();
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
    // Placed cards can cover the centre of a drop zone. Use its free lower
    // area so the click is delivered to the zone instead of an existing card.
    const box = action.tableauColumn ? await control.boundingBox() : null;
    await pointerClick(page, control, { timeout, steps: 1, checkpoint, verify, alreadyScrolled: true,
      alternativePoints: true, offsetY: box ? box.height * 0.35 : 0,
      activateInBackground: activateInBackground && !action.tableauColumn });
  } finally {
    await control.dispose().catch(() => {});
  }
}
module.exports = { readLearningPage, fetchSevenQuiz, applyLearningAction, isUnsentLearningAction };
