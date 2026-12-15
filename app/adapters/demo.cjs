'use strict';
const { setTimeout: delay } = require('node:timers/promises');
async function run({ signal, checkpoint, onProgress, choose, chooseCourse, maxUnits = 1 }) {
  const report = { test: 'comet_studio_demo', demo: true, status: 'running', startedAt: new Date().toISOString(), exercisesCompleted: 0, iterations: [], steps: {} };
  try {
    if (chooseCourse) {
      const course = await choose([{ title: 'Parcours de démonstration', level: 'Simulation', action: 'Continuer', joined: true }]);
      report.selection = { title: course.title, status: 'opened' };
    }
    const limit = Number.isFinite(maxUnits) ? maxUnits : Infinity;
    for (let unit = 0; unit < limit; unit++) {
      for (const [phase, message] of [
        ['connection', 'Simulation : connexion au navigateur'],
        ['navigation', 'Simulation : lecture de la page'],
        ['instructions', 'Simulation : lecture des consignes'],
        ['assistant', 'Simulation : attente d’une réponse'],
        ['insertion', 'Simulation : saisie du code'],
        ['validation', 'Simulation : résultat validé']
      ]) {
        await checkpoint();
        signal.throwIfAborted();
        onProgress({ phase, message, exercisesCompleted: report.exercisesCompleted });
        await delay(700, null, { signal });
      }
      report.exercisesCompleted++;
      report.iterations.push({ number: unit + 1, simulated: true });
    }
    report.status = 'success';
  } catch (error) {
    report.status = signal.aborted ? 'cancelled' : 'error';
    report.error = signal.aborted ? 'Démonstration arrêtée.' : error.message;
  }
  report.finishedAt = new Date().toISOString();
  return report;
}
module.exports = { run };
