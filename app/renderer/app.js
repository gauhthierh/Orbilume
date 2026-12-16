'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const icons = {
 grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
 layers:'<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 settings:'<path d="m9 3-1 3-3 1-2 4 2 2v4l4 2 3-1 3 1 4-2v-4l2-2-2-4-3-1-1-3z"/><circle cx="12" cy="11" r="3"/>',
 shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/>',
 help:'<circle cx="12" cy="12" r="9"/><path d="M9 8a3 3 0 0 1 6 1c0 2-3 2-3 4m0 3v.1"/>',
 pulse:'<path d="M2 12h5l3-8 4 16 3-8h5"/>',
 activity:'<path d="M4 20V10m8 10V4m8 16v-8"/>',
 arrow:'<path d="M4 12h15m-5-5 5 5-5 5"/>',
 play:'<path d="m7 4 14 8-14 8z"/>',
 pause:'<path d="M8 4v16M16 4v16"/>',
 stop:'<rect x="5" y="5" width="14" height="14" rx="2"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
 terminal:'<path d="m5 5 6 6-6 6m8 1h7"/>',
 download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
 flask:'<path d="M9 3h6m-5 0v7L4 20h16l-6-10V3M7 15h10"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
 refresh:'<path d="M20 7V3l-3 3a8 8 0 1 0 3 11M20 3h-5"/>',
 globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
 sliders:'<path d="M3 7h6m6 0h6M3 17h12m4 0h2"/><circle cx="12" cy="7" r="3"/><circle cx="17" cy="17" r="2"/>',
 check:'<path d="m5 12 4 4L20 5"/>',
 folder:'<path d="M3 7V4h6l3 3h9v13H3z"/>',
 close:'<path d="m6 6 12 12M18 6 6 18"/>'
};
function icon(name) { return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.info}</svg>`; }
$$('[data-icon]').forEach(node => { node.outerHTML = icon(node.dataset.icon); });
function node(tag, className, text) { const item = document.createElement(tag); if (className) item.className = className; if (text !== undefined) item.textContent = text; return item; }
let api = window.comet;
let settings;
let adapterMetadata = [];
let session = null;
let sessions = [];
let activeAdapters = [];
let followedId;
const catalogueAdapters = new Set(['yquest', 'seven', 'voltaire']);
let busy = false;
let history = [];
let view = 'dashboard';
let startMode = 'resume';
let selectedReport;
const reportedTerminal = new Set();
let toastTimer;
let launchPending = false;
const statusNames = { running: 'En cours', paused: 'En pause', pausing: 'Pause demandée', choosing: 'À vous de choisir', stopping: 'Arrêt en cours', success: 'Terminée', error: 'Erreur', cancelled: 'Arrêtée', interrupted: 'Interrompue' };
const names = { dashboard: 'Tableau de bord', integrations: 'Intégrations', history: 'Historique', accounts:'Comptes', settings: 'Réglages', help: 'Bien démarrer' };
const terminal = new Set(['success','error','cancelled','interrupted']);
const date = value => new Date(value).toLocaleString('fr-FR', { day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit' });
function toast(message, error = false) {
  const box = $('#toast'); box.textContent = message; box.className = 'toast' + (error ? ' error' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => box.classList.add('hidden'), error ? 13000 : 5000);
}
const safe = callback => async event => { try { await callback(event); } catch (error) { toast(error.message, true); } };
const updateMessages = {
  disabled: 'Mises à jour indisponibles pour cette installation.',
  idle: 'Vous pouvez rechercher une nouvelle version.',
  checking: 'Recherche en cours…',
  'authentication-required': 'Le dépôt privé requiert un jeton GitHub de lecture sur ce PC. Consultez le guide de publication.',
  current: 'Vous utilisez la dernière version disponible.',
  'different-series': 'La dernière release GitHub appartient à une autre série. Aucune mise à jour 0.x publiée comme dernière version.',
  downloading: 'Téléchargement de la mise à jour…',
  ready: 'Mise à jour téléchargée. Terminez les sessions avant de redémarrer.',
  installing: 'Redémarrage pour installer la mise à jour…',
  error: 'La mise à jour a échoué. Vérifiez la connexion et réessayez.'
};
function renderUpdate(state) {
  $('#update-status').textContent = updateMessages[state] || updateMessages.disabled;
  $('#check-updates').disabled = ['disabled', 'checking', 'downloading', 'ready', 'installing'].includes(state);
  $('#install-update').classList.toggle('hidden', state !== 'ready');
}
function navigate(next) {
  if (!names[next]) return;
  view = next;
  $$('.view').forEach(element => element.classList.toggle('hidden', element.id !== 'view-' + next));
  $$('.nav-item[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === next));
  $('#page-name').textContent = names[next];
  if (next === 'history') void refreshHistory().catch(error => toast(error.message,true));
  window.scrollTo(0,0);
}
$$('[data-view]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
$('.brand').addEventListener('click', event => { event.preventDefault(); navigate('dashboard'); });
function setMode(mode) {
  const catalogue = catalogueAdapters.has($('#adapter').value);
  if ((!catalogue && mode === 'all') || ($('#adapter').value === 'demo' && mode === 'afk')) mode = 'resume';
  $('[data-mode="afk"]').classList.toggle('hidden', $('#adapter').value === 'demo');
  $('[data-mode="all"]').classList.toggle('hidden', !catalogue);
  startMode = mode;
  if (mode === 'all' && $('#limit').value !== 'duration') $('#limit').value = '0';
  $$('[data-mode]').forEach(button => { button.classList.toggle('selected',button.dataset.mode===mode); button.setAttribute('aria-pressed',String(button.dataset.mode===mode)); });
  $('#start-hint').textContent = mode === 'resume' ? 'Reprend la page YQuest déjà ouverte dans Comet.' : 'Les parcours seront proposés après la connexion à YQuest.';
  const id=$('#adapter').value;
  if (id === 'demo') $('#start-hint').textContent = 'Simulation locale. Aucune interaction avec un site réel.';
  if (['seven','voltaire'].includes(id)) $('#start-hint').textContent = mode==='resume' ? 'Reprend l’entraînement déjà ouvert dans Comet.' : 'Propose les activités visibles dans l’onglet du site. Ouvrez sa liste d’entraînements avant le lancement.';
  if (mode === 'all') $('#start-hint').textContent = id === 'yquest' ?
    'Enchaîne les parcours auxquels vous êtes déjà inscrit dans YQuest.' : 'Parcourt automatiquement les activités accessibles du catalogue.';
  if (mode === 'afk') {
    $('#limit').value = 'duration';
    $('#start-hint').textContent = 'Garde la page d’accueil ouverte et l’actualise toutes les cinq minutes, sans lancer d’exercice.';
  }
  $('#limit').disabled = launchPending || mode === 'afk';
  renderDuration();
  $('#learning-next').disabled = launchPending || mode === 'all' || mode === 'afk';
}
$$('[data-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.mode)));
$('#adapter').addEventListener('change', () => {
  const id=$('#adapter').value, demo=id==='demo';
  const metadata=adapterMetadata.find(a=>a.id===id);
  $('#site-host').textContent = metadata?.host || (demo?'Local • sans navigateur':'ynov.vimtails.fr');
  $('#site-symbol').textContent = {demo:'D',yquest:'Y',seven:'7',voltaire:'V'}[id];
  $('#site-badge').textContent = demo ? 'Simulation' : id==='yquest'?'Connecteur actif':'Connecteur direct';
  $('#learning-options').classList.toggle('hidden',!['seven','voltaire'].includes(id));
  setMode(startMode !== 'afk' && catalogueAdapters.has(id) && $('#limit').value === 'duration' ? 'all' : startMode);
  renderSession();
});
function chooseAdapter(id) { $('#adapter').value = id; $('#adapter').dispatchEvent(new Event('change')); navigate('dashboard'); }
$('#use-yquest').addEventListener('click', () => chooseAdapter('yquest'));
$('#use-demo').addEventListener('click', () => chooseAdapter('demo'));
$('#use-seven').addEventListener('click', () => chooseAdapter('seven'));
$('#use-voltaire').addEventListener('click', () => chooseAdapter('voltaire'));
$('#try-demo').addEventListener('click', () => { chooseAdapter('demo'); toast('Démonstration sélectionnée. Cliquez sur « Lancer la session ».'); });
function renderTelemetry(available) {
  const consent = $('#telemetry-consent');
  consent.checked = available && settings.telemetryEnabled === true;
  consent.disabled = !available;
  $('#telemetry-status').textContent = available ? '' : 'Réception des erreurs non configurée pour cette version.';
}
$('#telemetry-consent').addEventListener('change', safe(async event => {
  const control = event.target;
  control.disabled = true;
  try { settings.telemetryEnabled = await api.setTelemetryConsent(control.checked); }
  finally { renderTelemetry(true); }
}));
function populateSettings() {
  $('#cdp-url').value = settings.cdpUrl; $('#executable').value = settings.executable;
  $('#user-data-dir').value = settings.userDataDir; $('#gofmt').value = settings.gofmt;
  $('#assistant-mode').value = settings.assistantMode;
  $('#learning-min').value = settings.learningDelayMin ?? 1000;
  $('#learning-max').value = settings.learningDelayMax ?? 2000;
  $('#learning-next').checked = settings.learningAutoNext ?? true;
}
function renderStats() {
  const count = history.filter(row => !row.demo).reduce((total,row) => total + (row.exercisesCompleted||0) + (row.questionBlocksCompleted||0),0);
  $('#total-completed').textContent = String(count).padStart(2,'0');
  $('#session-count').textContent = history.length;
  $('#last-activity').textContent = history.length ? new Date(history[0].startedAt).toLocaleDateString('fr-FR',{day:'2-digit',month:'short'}) : '—';
}
function renderHistory() {
  const text = $('#history-search').value.trim().toLocaleLowerCase(); const filter = $('#history-filter').value;
  const rows = history.filter(row => (filter === 'all' || row.adapterId === filter || (filter === 'error' && ['error','interrupted'].includes(row.status))) && `${row.name} ${row.id} ${statusNames[row.status]}`.toLocaleLowerCase().includes(text));
  const body = $('#history-rows'); body.replaceChildren();
  for (const row of rows) {
    const tr = node('tr');
    const first = node('td',null,row.name); first.append(node('small',null,row.id.slice(0,8))); tr.append(first);
    tr.append(node('td',null,date(row.startedAt)));
    const status = node('td'); status.append(node('span','status-badge '+row.status,statusNames[row.status] || row.status)); tr.append(status);
    tr.append(node('td','mono',String((row.exercisesCompleted||0)+(row.questionBlocksCompleted||0))));
    const action = node('td'); const button = node('button','button secondary','Voir le rapport'); button.addEventListener('click',safe(() => showReport(row.id))); action.append(button); tr.append(action); body.append(tr);
  }
  $('#history-empty').classList.toggle('hidden',rows.length>0);
  renderStats();
}
async function refreshHistory() { history = await api.history(); renderHistory(); }
$('#refresh-history').addEventListener('click',safe(refreshHistory));
$('#history-search').addEventListener('input',renderHistory);
$('#history-filter').addEventListener('change',renderHistory);
async function showReport(id) {
  selectedReport = await api.report(id); $('#report-title').textContent = selectedReport.name + ' · ' + id.slice(0,8);
  $('#report-summary').replaceChildren(node('span','status-badge '+selectedReport.status,statusNames[selectedReport.status]),node('span',null,date(selectedReport.startedAt)));
  $('#report-content').textContent = JSON.stringify(selectedReport.report || selectedReport,null,2);
  $('#report-dialog').showModal();
}
$('#close-report').addEventListener('click',() => $('#report-dialog').close());
$('#export-report').addEventListener('click',safe(async () => { if (selectedReport && await api.exportReport(selectedReport.id)) toast('Rapport exporté.'); }));
$('#export-current').addEventListener('click',safe(async () => { if (session && await api.exportReport(session.id)) toast('Rapport exporté.'); }));
function renderLogs() {
  const container = $('#log-lines'); const wasBottom = container.scrollHeight-container.scrollTop-container.clientHeight<35;
  const search = $('#log-search').value.toLocaleLowerCase();
  const lines = [...(session?.logs||[])];
  if (session?.error) lines.push({at:session.finishedAt||session.startedAt,level:'error',message:session.error});
  $('#log-count').textContent = `${lines.length} événement${lines.length>1?'s':''}`;
  container.replaceChildren();
  const selected = lines.filter(line => line.message.toLocaleLowerCase().includes(search));
  for (const line of selected) {
    const row = node('div','log-line '+line.level);
    row.append(node('time',null,new Date(line.at).toLocaleTimeString('fr-FR')),node('span','log-level',line.level==='error'?'ERR':'INFO'),node('span','log-message',line.message)); container.append(row);
  }
  if (!selected.length) container.append(node('div','empty-log',search?'Aucun événement correspondant.':'Les événements de votre session apparaîtront ici.'));
  if (wasBottom || !search) container.scrollTop = container.scrollHeight;
}
$('#log-search').addEventListener('input',renderLogs);
function renderElapsed() {
  const timed = session?.deadlineAt && !session.finishedAt;
  const seconds = session ? Math.max(0, timed
    ? Math.ceil((Date.parse(session.deadlineAt) - Date.now()) / 1000)
    : Math.floor(((session.finishedAt ? Date.parse(session.finishedAt) : Date.now()) - Date.parse(session.startedAt)) / 1000)) : 0;
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const clock = time.slice(time[0] ? 0 : 1).map(part => String(part).padStart(2, '0')).join(':');
  $('#elapsed').textContent = timed ? clock + ' restantes' : clock;
}
function canLaunch() {
  const adapter = $('#adapter').value;
  return !launchPending && !activeAdapters.includes(adapter);
}
function updateSessionState(value) {
  sessions = value.sessions ?? (value.session ? [value.session] : []);
  activeAdapters = value.activeAdapters ?? sessions.filter(row => !terminal.has(row.status)).map(row => row.adapterId);
  busy = value.busy;
  followedId = sessions.find(row => row.id === followedId)?.id ?? value.session?.id;
}
function renderSession() {
  session = sessions.find(row => row.id === followedId) ?? null;
  const selectedActive = Boolean(session && !terminal.has(session.status));
  $('#start').disabled = !settings || !canLaunch();
  $('#run-actions').classList.toggle('hidden', !selectedActive);
  const picker = $('#view-session');
  $('#session-picker').classList.toggle('hidden', sessions.length < 2);
  const pickerKey = sessions.map(row => row.id + ':' + row.status).join(',');
  if (picker.dataset.key !== pickerKey) {
    picker.dataset.key = pickerKey;
    picker.replaceChildren(...sessions.map(row => {
      const option = node('option', null, row.name + ' · ' + (statusNames[row.status] || row.status));
      option.value = row.id;
      return option;
    }));
  }
  picker.value = followedId ?? '';
  for (const element of [...$$('#settings-form input, #settings-form select, #settings-form button'), ...$$('.account-form input,.account-form button')]) element.disabled = busy || launchPending;
  for (const element of [$('#adapter'), $('#limit'), $('#duration-minutes'), $('#duration-unit'), ...$$('[data-mode], [id^="use-"], #learning-options input'), $('#try-demo')]) element.disabled = launchPending;
  $('#limit').disabled = launchPending || startMode === 'afk';
  $('#learning-next').disabled = launchPending || startMode === 'all' || startMode === 'afk';
  $('#pause').disabled = !session || !['running','paused','pausing'].includes(session.status);
  $('#pause').innerHTML = icon(session && ['paused','pausing'].includes(session.status) ? 'play':'pause') + (session && ['paused','pausing'].includes(session.status) ? 'Reprendre':'Pause');
  $('#stop').disabled = session?.status === 'stopping' || Boolean(session && terminal.has(session.status));
  $('#run-status').textContent = session ? statusNames[session.status] || session.status : 'En attente';
  $('#run-status').className = 'status-badge '+(session?.status||'');
  $('#run-description').textContent = session ? `${session.name}${session.demo?' · simulation':''} · ${session.id.slice(0,8)}` : 'Prêt pour votre prochaine session';
  const count = (session?.exercisesCompleted||0)+(session?.questionBlocksCompleted||0);
  $('#live-count').textContent = `${count} activité${count>1?'s':''}`;
  let message = 'Aucune action en cours';
  if (session) message = {running:'Session en cours',pausing:'Pause à la fin de l’activité',paused:'En pause',choosing:'Choisissez un parcours',stopping:'Arrêt en cours…',success:'Rapport enregistré',error:'Consultez le journal',cancelled:'Session arrêtée',interrupted:'Session interrompue'}[session.status] || session.status;
  $('#live-message').textContent = session?.persistenceError || (session?.report?.stopReason === 'duration' && session.status === 'success' ? 'Durée programmée atteinte' : session?.report?.stopMessage || message);
  $('#live-dot').classList.toggle('active',selectedActive && session?.status==='running');
  $('#export-current').disabled = !session || !terminal.has(session.status) || Boolean(session.persistenceError);
  const phaseIndex = {connection:0,navigation:1,instructions:1,assistant:2,insertion:2,validation:3}[session?.phase] ?? -1;
  $$('#pipeline li').forEach((li,index) => {
    const done = session?.status==='success' ? (index<=phaseIndex) : index<phaseIndex;
    const isActive = index===phaseIndex && selectedActive;
    li.classList.toggle('done',done); li.classList.toggle('active',isActive);
    li.querySelector('.step-number').textContent = done ? '✓' : index+1;
    li.querySelector('.step-state').textContent = isActive ? (session?.status==='paused'?'PAUSE':'EN COURS') : done?'TERMINÉ':'';
  });
  const courses = session?.courses;
  $('#course-note').classList.toggle('hidden', session?.adapterId !== 'yquest');
  if (courses && session.status==='choosing') {
    const list = $('#course-list');
    const sessionId = session.id;
    if (list.dataset.key !== sessionId+':'+courses.id) {
      list.dataset.key = session.id+':'+courses.id; list.replaceChildren();
      courses.items.forEach((course,index) => {
        const button = node('button','course-option'); const label = node('div',null,course.title);
        label.append(node('small',null,`${course.level||'Parcours'} · ${course.joined?'Déjà inscrit':course.action}`)); button.append(label,node('span',null,'→'));
        button.addEventListener('click',safe(async () => { button.disabled=true; try { await api.command('select',{sessionId,id:courses.id,index}); } catch(error) {button.disabled=false;throw error;} })); list.append(button);
      });
    }
    if (!$('#courses-dialog').open) $('#courses-dialog').showModal();
  } else if ($('#courses-dialog').open) $('#courses-dialog').close();
  for (const finished of sessions.filter(row => terminal.has(row.status) && !reportedTerminal.has(row.id))) {
    reportedTerminal.add(finished.id);
    void refreshHistory().catch(error => toast(error.message,true));
    toast(finished.error || finished.persistenceError || (finished.name + ' · ' + (statusNames[finished.status] || finished.status) + '. Rapport enregistré.'), finished.status === 'error' || Boolean(finished.persistenceError));
  }
  renderElapsed(); renderLogs();
}
function renderDuration(selectAll = false) {
  const timed = $('#limit').value === 'duration';
  $('#duration-row').classList.toggle('hidden', !timed);
  if (timed && selectAll && catalogueAdapters.has($('#adapter').value)) setMode('all');
}
function launchSettings() {
  const timed = $('#limit').value === 'duration';
  const durationMinutes = timed ? Number($('#duration-minutes').value) * Number($('#duration-unit').value) : 0;
  if (timed && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)) {
    throw new Error('Choisissez une durée entre 1 et 1 440 minutes.');
  }
  return { ...settings, startMode, maxUnits: timed ? 0 : Number($('#limit').value), durationMinutes,
    learningDelayMin: Number($('#learning-min').value), learningDelayMax: Number($('#learning-max').value),
    learningAutoNext: startMode === 'all' || $('#learning-next').checked };
}
$('#limit').addEventListener('change', () => renderDuration(true));
$('#duration-unit').addEventListener('change', () => {
  const hours = $('#duration-unit').value === '60';
  const duration = $('#duration-minutes');
  duration.min = hours ? '0.5' : '1';
  duration.max = hours ? '24' : '1440';
  duration.step = hours ? '0.5' : '1';
  const value = Number(duration.value);
  const converted = hours ? value / 60 : value * 60;
  if (Number.isFinite(converted) && value > 0) duration.value = String(converted);
});
$('#view-session').addEventListener('change', event => { followedId = event.target.value; renderSession(); });
async function start() {
  if (!settings || !canLaunch()) return;
  const config = launchSettings();
  const adapter = $('#adapter').value;
  launchPending = true; renderSession();
  try {
    if (!busy) settings = await api.saveSettings(config);
    const started = await api.start(adapter, config);
    if (!sessions.some(row => row.id === started.id)) {
      sessions = [...sessions.filter(row => row.adapterId !== adapter), started];
      if (!terminal.has(started.status)) activeAdapters.push(adapter);
      busy = activeAdapters.length > 0;
    }
    followedId = started.id;
  }
  finally { launchPending=false; renderSession(); }
}
$('#start').addEventListener('click',safe(start));
$('#check-updates').addEventListener('click', safe(async () => renderUpdate(await api.checkUpdates())));
$('#install-update').addEventListener('click', safe(() => api.installUpdate()));
$('#pause').addEventListener('click',safe(() => api.command(['paused','pausing'].includes(session.status)?'resume':'pause', {sessionId: session.id})));
$('#stop').addEventListener('click',safe(() => api.command('stop', {sessionId: session.id})));
$('#cancel-course').addEventListener('click',safe(() => api.command('stop', {sessionId: session.id})));
$('#courses-dialog').addEventListener('cancel',event => {event.preventDefault();void api.command('stop', {sessionId: session.id}).catch(error=>toast(error.message,true));});
$('#settings-form').addEventListener('submit',safe(async event => {
  event.preventDefault();
  settings = await api.saveSettings({...settings,cdpUrl:$('#cdp-url').value,executable:$('#executable').value,userDataDir:$('#user-data-dir').value,gofmt:$('#gofmt').value,assistantMode:$('#assistant-mode').value});
  populateSettings(); toast('Réglages enregistrés.');
}));
$$('[data-browse]').forEach(button => button.addEventListener('click',safe(async () => {
  const path = await api.browse(button.dataset.browse);
  if (path) $(button.dataset.browse==='userDataDir'?'#user-data-dir':'#'+button.dataset.browse).value = path;
})));
$('#open-data').addEventListener('click',safe(() => api.openData()));
$('#open-credentials-folder').addEventListener('click',safe(() => api.openData()));
function showCredentials(value) {
  $('#credentials-path').textContent=value.filePath;
  for(const form of $$('.account-form')){
    const account=value.accounts[form.dataset.credential];
    form.elements.username.value=account?.username||'';
    form.elements.password.value='';
    form.elements.password.placeholder=account?.hasPassword?'Mot de passe enregistré — laisser vide pour le conserver':'Renseigner le mot de passe';
    form.elements.enabled.checked=account?.enabled??true;
    form.querySelector('.account-status').textContent=account?.hasPassword?(account.enabled?'Compte enregistré • connexion automatique activée':'Compte enregistré • connexion automatique désactivée'):'Aucun compte enregistré';
  }
}
for(const form of $$('.account-form')){
  form.addEventListener('submit',safe(async event=>{
    event.preventDefault();if(busy||launchPending)return;
    const button=form.querySelector('[type="submit"]');button.disabled=true;
    try{
      const status=await api.saveCredentials({provider:form.dataset.credential,username:form.elements.username.value,password:form.elements.password.value,enabled:form.elements.enabled.checked});
      // Do not clear unsaved changes on the other sites' forms.
      const current=status.accounts[form.dataset.credential];
      form.elements.username.value=current.username;form.elements.password.value='';
      form.elements.password.placeholder='Mot de passe enregistré — laisser vide pour le conserver';
      form.querySelector('.account-status').textContent=current.enabled?'Compte enregistré • connexion automatique activée':'Compte enregistré • connexion automatique désactivée';
      $('#credentials-path').textContent=status.filePath;toast('Compte enregistré localement.');
    }finally{button.disabled=busy||launchPending;}
  }));
  form.querySelector('[data-delete-account]').addEventListener('click',safe(async()=>{
    if(busy||launchPending)return;
    const button=form.querySelector('[data-delete-account]');button.disabled=true;
    try{
      const status=await api.deleteCredentials(form.dataset.credential);
      form.reset();form.elements.username.value='';form.elements.password.value='';
      form.elements.password.placeholder='Renseigner le mot de passe';
      form.querySelector('.account-status').textContent='Aucun compte enregistré';
      $('#credentials-path').textContent=status.filePath;toast('Compte supprimé de Studio.');
    }finally{button.disabled=busy||launchPending;}
  }));
}
async function diagnose() {
  for(const button of [$('#diagnose'),$('#help-diagnose')]) button.disabled=true;
  try {
    const result = await api.diagnose();
    const pill=$('#connection-pill'); pill.classList.toggle('connected',result.cdp); pill.replaceChildren(node('i'),document.createTextNode(result.cdp?'Navigateur connecté':'Navigateur non connecté'));
    const panel=$('#diagnostics-result'); panel.replaceChildren();
    for (const [label,good,detail] of [['Connexion CDP',result.cdp,result.connectionMessage],['Navigateur Comet',Boolean(result.executable),result.executable||result.browserMessage],['Contrôle Go (gofmt)',result.gofmt,result.gofmt?'Le contrôle syntaxique est disponible.':'Installez Go ou indiquez le chemin de gofmt.']]) {
      const item=node('div','diagnostic-item'); item.append(node('strong',good?'good':'warn',`${good?'✓':'○'} ${label}`),node('small',null,detail));panel.append(item);
    }
    panel.classList.remove('hidden');navigate('settings');
    toast(result.cdp?'Connexion établie. Diagnostic affiché.':'Diagnostic terminé. Consultez les résultats sous les réglages.');
  } finally {for(const button of [$('#diagnose'),$('#help-diagnose')])button.disabled=false;}
}
$('#diagnose').addEventListener('click',safe(diagnose));$('#help-diagnose').addEventListener('click',safe(diagnose));
$('#open-browser').addEventListener('click',safe(async () => {
  const button=$('#open-browser');button.disabled=true;toast('Connexion à Comet… Cela peut prendre quelques secondes.');
  try {const selected=$('#adapter').value;await api.openBrowser(selected==='demo'?'yquest':selected);toast('Comet est prêt pour le site choisi.');} finally {button.disabled=false;}
}));
document.addEventListener('keydown',safe(async event => {
  if ((event.ctrlKey||event.metaKey)&&event.key===',') {event.preventDefault();navigate('settings');}
  if ((event.ctrlKey||event.metaKey)&&event.key==='Enter'&&view==='dashboard'&&!$('dialog[open]')) {event.preventDefault();await start();}
}));
async function init() {
  if (!api) throw new Error('Lancez cette interface avec Comet Studio (npm start), et non en ouvrant le fichier HTML.');
  let earlyUpdate;
  let updateState;
  api.onUpdate(state => { updateState = state; renderUpdate(state); });
  api.onChange(value => {
    if (!settings) { earlyUpdate = value; return; }
    updateSessionState(value);
    renderSession();
  });
  const initial=await api.bootstrap();settings=initial.settings;adapterMetadata=initial.adapters;updateSessionState(earlyUpdate ?? initial);history=initial.history;
  renderUpdate(updateState ?? initial.updateState ?? 'disabled');
  renderTelemetry(initial.telemetryAvailable === true);
  $('#version').textContent='v'+initial.version;$('#platform').textContent={win32:'Windows',darwin:'macOS',linux:'Linux'}[initial.platform]||initial.platform;
  $('#limit').value=settings.durationMinutes ? 'duration' : String(settings.maxUnits);
  if(settings.durationMinutes) $('#duration-minutes').value=String(settings.durationMinutes);
  renderDuration();
  if (!$('#limit').value) {const option=node('option',null,settings.maxUnits+' activités');option.value=settings.maxUnits;$('#limit').append(option);$('#limit').value=String(settings.maxUnits);}
  setMode(settings.startMode);populateSettings();$('#adapter').dispatchEvent(new Event('change'));renderHistory();renderSession();
  if(api.credentials)void api.credentials().then(showCredentials).catch(error=>toast(error.message,true));
  setInterval(renderElapsed,1000);
}
init().catch(error=>{toast(error.message,true);$('#start').disabled=true;});
