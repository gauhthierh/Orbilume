'use strict';
const { RunControl, isCancellation } = require('./control.cjs');
const { getAdapter } = require('./adapters/index.cjs');
const {getCredentials,redactSecrets}=require('./credentials.cjs');
const activeSecrets=[];
const port = process.parentPort;
const send = message => {const safe=redactSecrets(message,activeSecrets);return port ? port.postMessage(safe) : process.send?.(safe);};
const receive = callback => port ? port.on('message', event => callback(event.data)) : process.on('message', callback);
let busy = false;
let selection = null;
let choiceId = 0;
const control = new RunControl(status => send({ type: 'status', status }));
console.error = (...parts) => send({ type: 'log', level: 'info', message: parts.map(String).join(' ') });
function choose(courses) {
  return new Promise((resolve, reject) => {
    control.signal.throwIfAborted();
    const id = ++choiceId;
    selection = { id, courses, resolve, reject };
    send({ type: 'courses', id, courses });
  });
}
function stop() {
  control.stop();
  selection?.reject(Object.assign(new Error('Sélection annulée.'), { code: 'USER_CANCELLED' }));
  selection = null;
}
async function start({ adapterId, settings, deadlineAt }) {
  if (busy) return;
  busy = true;
  let timedOut = false;
  const deadline = Date.parse(deadlineAt);
  const checkDeadline = () => {
    if (!control.signal.aborted && Date.now() >= deadline) {
      timedOut = true;
      stop();
    }
  };
  const timer = deadlineAt ? setTimeout(checkDeadline, Math.max(0, deadline - Date.now())) : null;
  const finish = report => {
    if (timedOut && report.status === 'cancelled') {
      delete report.error;
      report.status = 'success';
      report.stopReason = 'duration';
    }
    send({ type: 'done', report });
  };
  try {
    if(['yquest','seven','voltaire'].includes(adapterId)&&process.env.COMET_CREDENTIALS_FILE){
      const account=getCredentials(process.env.COMET_CREDENTIALS_FILE,adapterId);
      if(account.password)activeSecrets.push(account.password);
    }
    send({ type: 'status', status: 'running' });
    const run = settings.startMode === 'afk' ? context => require('./afk.cjs').runAfk(adapterId, context)
      : getAdapter(adapterId).run;
    const report = await run({
      chooseCourse: settings.startMode === 'choose', choose,
      maxUnits: settings.durationMinutes || settings.maxUnits === 0 ? Infinity : settings.maxUnits,
      singleStep: !settings.durationMinutes && settings.maxUnits === 1,
      signal: control.signal,
      checkpoint: async () => { checkDeadline(); await control.checkpoint(); checkDeadline(); control.signal.throwIfAborted(); },
      quiet: true,
      settings,
      onProgress: event => { if (event.phase !== 'finished') send({ type: 'progress', ...event }); }
    });
    finish(report);
  } catch (error) {
    finish({ status: isCancellation(control.signal, error) ? 'cancelled' : 'error', error: error.message, finishedAt: new Date().toISOString() });
  } finally {
    clearTimeout(timer);
    // Le moteur est isolé : quitter ce processus ne ferme pas le navigateur Comet.
    setTimeout(() => process.exit(0), 40);
  }
}
receive(message => {
  if (message?.type === 'start') void start(message);
  if (message?.type === 'pause') control.pause();
  if (message?.type === 'resume') control.resume();
  if (message?.type === 'stop') stop();
  if (message?.type === 'select' && selection && message.id === selection.id && Number.isInteger(message.index) && selection.courses[message.index]) {
    const { courses, resolve } = selection;
    selection = null;
    resolve(courses[message.index]);
  }
});
