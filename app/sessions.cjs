'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const { writeJSON, validateSettings } = require('./settings.cjs');
const { getAdapter } = require('./adapters/index.cjs');

const ACTIVE = new Set(['running', 'pausing', 'paused', 'choosing', 'stopping']);
class Sessions extends EventEmitter {
  constructor(directory, fork, reportError = () => {}) {
    super();
    this.directory = path.join(directory, 'sessions');
    this.fork = fork;
    this.reportError = reportError;
    this.runs = new Map();
    this.recoveryFailures = new Map();
    this.latestId = null;
    fs.mkdirSync(this.directory, { recursive: true });
    for (const row of this.history()) {
      if (ACTIVE.has(row.status)) {
        row.status = 'interrupted';
        row.courses = null;
        row.finishedAt = new Date().toISOString();
        row.error = "L'application a été fermée avant la fin de cette session.";
        this.persist({ row });
        this.reportError('interrupted', { adapter: row.adapterId, phase: row.phase });
        if (row.persistenceError) this.recoveryFailures.set(row.id, row);
      }
    }
  }
  file(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Identifiant de session invalide.');
    return path.join(this.directory, id, 'session.json');
  }
  get busy() { return [...this.runs.values()].some(run => run.child); }
  snapshot(id = this.latestId) {
    const row = this.runs.get(id)?.row;
    return row ? structuredClone(row) : null;
  }
  state() {
    const runs = [...this.runs.values()];
    return {
      session: this.snapshot(),
      sessions: runs.map(run => structuredClone(run.row)),
      activeAdapters: runs.filter(run => run.child).map(run => run.row.adapterId),
      busy: this.busy
    };
  }
  broadcast() { this.emit('change', this.snapshot()); }
  history() {
    return fs.readdirSync(this.directory).flatMap(id => {
      try { return [this.read(id)]; } catch { return []; }
    }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  read(id) {
    const recovered = this.recoveryFailures.get(id);
    if (recovered) return structuredClone(recovered);
    const row = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
    if (row?.id !== id || typeof row.startedAt !== 'string' || typeof row.status !== 'string') {
      throw new Error('Rapport de session incomplet ou invalide.');
    }
    return row;
  }
  start(adapterId, settings) {
    const adapter = getAdapter(adapterId);
    const config = validateSettings(settings);
    const active = [...this.runs.values()].filter(run => run.child);
    if (active.some(run => run.row.adapterId === adapterId)) throw new Error('Une session est déjà en cours pour cette intégration.');
    if (config.startMode === 'all' && adapterId === 'demo') {
      throw new Error('Choisissez une intégration en ligne pour le mode Toutes les activités.');
    }
    if (config.startMode === 'afk' && (adapterId === 'demo' || !config.durationMinutes)) {
      throw new Error('Le mode AFK nécessite un site et une durée.');
    }
    if (config.startMode === 'all') config.learningAutoNext = true;
    const id = randomUUID();
    const dataDir = path.dirname(this.file(id));
    const started = Date.now();
    const row = { id, adapterId, name: adapter.metadata.name, demo: adapterId === 'demo', status: 'running', phase: 'connection', startedAt: new Date(started).toISOString(), exercisesCompleted: 0, questionBlocksCompleted: 0, logs: [], courses: null };
    if (config.durationMinutes) row.deadlineAt = new Date(started + config.durationMinutes * 60000).toISOString();
    writeJSON(this.file(id), row);
    for (const [previousId, previous] of this.runs) {
      if (previous.row.adapterId === adapterId) this.runs.delete(previousId);
    }
    const run = { row, child: null, deadlineTimer: null, stopTimer: null, checkpointTimer: null, finished: false, timedOut: false };
    this.runs.set(id, run);
    this.latestId = id;
    try {
      const env = { ...process.env, CDP_URL: config.cdpUrl, COMET_DATA_DIR: dataDir, COMET_ASSISTANT_MODE: config.assistantMode, COMET_CREDENTIALS_FILE: path.join(path.dirname(this.directory), '.env') };
      for (const [key, value] of [['COMET_EXECUTABLE', config.executable], ['COMET_USER_DATA_DIR', config.userDataDir], ['GOFMT_EXECUTABLE', config.gofmt]]) {
        if (value) env[key] = value; else delete env[key];
      }
      const child = this.fork(path.join(__dirname, 'worker.cjs'), { env, cwd: dataDir });
      run.child = child;
      const finish = report => {
        if (run.finished) return;
        run.finished = true;
        clearTimeout(run.deadlineTimer);
        if (run.timedOut && report.status === 'cancelled') {
          const { error, ...result } = report;
          report = { ...result, status: 'success', stopReason: 'duration' };
        }
        const exercisesCompleted = report.exercisesCompleted ?? row.exercisesCompleted;
        const questionBlocksCompleted = report.questionBlocksCompleted ?? row.questionBlocksCompleted;
        Object.assign(row, {
          status: report.status || 'error', finishedAt: report.finishedAt || new Date().toISOString(),
          courses: null, report: { ...report, exercisesCompleted, questionBlocksCompleted },
          error: report.error, exercisesCompleted, questionBlocksCompleted
        });
        this.persist(run);
        if (row.status === 'error') {
          this.reportError('session', { adapter: adapterId, phase: row.phase, code: report.errorCode, message: report.error });
        } else if (Array.isArray(report.activities) && report.activities.some(activity => activity.status === 'skipped')) {
          const skipped = report.activities.find(activity => activity.status === 'skipped');
          this.reportError('session', { adapter: adapterId, phase: row.phase, message: skipped.reason });
        }
        this.broadcast();
      };
      child.on('message', message => {
        if (run.child !== child || run.finished || !message) return;
        if (message.type === 'log') this.log(row, message.message, message.level);
        if (message.type === 'status' && row.status !== 'stopping') row.status = message.status;
        if (message.type === 'progress') {
          row.phase = message.phase ?? row.phase;
          row.exercisesCompleted = message.exercisesCompleted ?? row.exercisesCompleted;
          row.questionBlocksCompleted = message.questionBlocksCompleted ?? row.questionBlocksCompleted;
          this.log(row, message.message);
        }
        if (message.type === 'courses' && row.status !== 'stopping') {
          row.status = 'choosing';
          row.courses = { id: message.id, items: message.courses };
          this.log(row, 'Choisissez un parcours pour poursuivre.');
        }
        if (message.type === 'done') finish(message.report);
        else { this.queueCheckpoint(run); this.broadcast(); }
      });
      child.on('exit', code => {
        if (run.child !== child) return;
        run.child = null;
        clearTimeout(run.stopTimer);
        if (!run.finished && run.timedOut) finish({
          status: 'error', stopReason: 'duration',
          error: "Durée atteinte. Le moteur s'est arrêté avant de transmettre son rapport final."
        });
        else if (!run.finished) finish({
          status: row.status === 'stopping' && code === 0 ? 'cancelled' : 'error',
          errorCode: 'worker-exit',
          error: row.status === 'stopping' && code === 0 ? 'Session arrêtée.' : `Le moteur s'est arrêté (code ${code}).`
        });
        else this.broadcast();
      });
      child.on('error', error => {
        if (run.child !== child) return;
        run.child = null;
        clearTimeout(run.stopTimer);
        try { child.kill(); } catch { /* Le canal est déjà fermé. */ }
        if (!run.finished) finish({ status: 'error', errorCode: 'worker-error', error: error.message || "Le moteur n'a pas pu démarrer." });
        else this.broadcast();
      });
      if (row.deadlineAt) {
        run.deadlineTimer = setTimeout(() => this.stop(run, true), Math.max(0, Date.parse(row.deadlineAt) - Date.now()));
      }
      child.postMessage({ type: 'start', adapterId, settings: config, deadlineAt: row.deadlineAt });
    } catch (error) {
      const failedChild = run.child;
      run.child = null;
      clearTimeout(run.deadlineTimer);
      try { failedChild?.kill(); } catch { /* Conserver l'erreur de démarrage. */ }
      Object.assign(row, { status: 'error', error: error.message, finishedAt: new Date().toISOString() });
      this.persist(run);
      this.reportError('session', { adapter: adapterId, phase: row.phase, code: 'worker-error' });
      this.broadcast();
      throw error;
    }
    this.broadcast();
    return this.snapshot(id);
  }
  persist(run) {
    clearTimeout(run.checkpointTimer);
    run.checkpointTimer = null;
    const { persistenceError, ...row } = run.row;
    try {
      writeJSON(this.file(row.id), { ...row, courses: null });
      delete run.row.persistenceError;
    } catch (error) {
      if (!persistenceError) {
        run.row.persistenceError = 'Le rapport local n’a pas pu être enregistré (' + (error.code || error.message) + ').';
        this.log(run.row, run.row.persistenceError, 'error');
        this.reportError('storage', { adapter: row.adapterId, phase: row.phase });
      }
    }
  }
  queueCheckpoint(run) {
    if (run.checkpointTimer) return;
    run.checkpointTimer = setTimeout(() => {
      const previousError = run.row.persistenceError;
      this.persist(run);
      if (run.row.persistenceError !== previousError) this.broadcast();
    }, 500);
  }
  log(row, message, level = 'info') {
    if (!message) return;
    row.logs.push({ at: new Date().toISOString(), level, message: String(message).slice(0, 4000) });
    if (row.logs.length > 500) row.logs.shift();
  }
  stop(run, timedOut = false) {
    const { row, child } = run;
    if (!child || run.finished || row.status === 'stopping') return;
    run.timedOut = timedOut;
    clearTimeout(run.deadlineTimer);
    row.status = 'stopping';
    row.courses = null;
    if (timedOut) this.log(row, 'Durée programmée atteinte. Arrêt de la session.');
    run.stopTimer = setTimeout(() => { if (run.child === child) child.kill(); }, 2500);
    this.persist(run);
    try { child.postMessage({ type: 'stop' }); } catch { child.kill(); }
    this.broadcast();
  }
  command(action, payload = {}) {
    const id = payload.sessionId ?? this.latestId;
    const run = this.runs.get(id);
    if (!run?.child || run.finished) throw new Error('Aucune session active pour cette commande.');
    const { row, child } = run;
    if (action === 'stop') {
      this.stop(run);
      return this.snapshot(id);
    }
    if (action === 'pause' && row.status !== 'running') throw new Error('La session ne peut pas être mise en pause maintenant.');
    if (action === 'resume' && !['paused', 'pausing'].includes(row.status)) throw new Error("La session n'est pas en pause.");
    if (action === 'select') {
      const courses = row.courses;
      if (!courses || payload.id !== courses.id || !Number.isInteger(payload.index) || !courses.items[payload.index]) throw new Error('Parcours invalide ou liste expirée.');
      child.postMessage({ type: action, id: payload.id, index: payload.index });
      row.status = 'running';
      row.courses = null;
    } else if (['pause', 'resume'].includes(action)) {
      child.postMessage({ type: action });
    } else throw new Error('Commande inconnue.');
    this.queueCheckpoint(run);
    this.broadcast();
    return this.snapshot(id);
  }
  async shutdown() {
    await Promise.all([...this.runs.values()].filter(run => run.child).map(async run => {
      const child = run.child;
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(3000) }).catch(() => {});
      this.stop(run);
      await exited;
      if (run.child === child) child.kill();
    }));
  }
}
module.exports = { Sessions };
