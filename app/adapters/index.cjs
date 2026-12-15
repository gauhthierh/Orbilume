'use strict';
// Un adaptateur exporte metadata et run(context). Voir docs/ADAPTERS.md.
const adapters = new Map([
  ['seven', { metadata: { id:'seven', name:'7Speaking', host:'user.7speaking.com', description:'Activités d’actualité : quiz à choix unique et réponses à compléter. Connexion directe à votre session Comet.', capabilities:['Quiz', 'Texte à compléter', 'Sans Assistant'] }, run: context => require('./learning.cjs').run('seven',context) }],
  ['voltaire', { metadata: { id:'voltaire', name:'Projet Voltaire', host:'projet-voltaire.fr', description:'Entraînements : faute, mot à identifier, dictées à trous et tableaux de classement. Connexion directe à votre session Comet.', capabilities:['Faute', 'Mot', 'Dictée', 'Classement', 'Sans Assistant'] }, run: context => require('./learning.cjs').run('voltaire',context) }],
  ['yquest', { metadata: { id: 'yquest', name: 'YQuest', host: 'ynov.vimtails.fr', description: 'Go, ateliers de code avec fichiers, atelier Git, leçons et quiz. Compatibilité à confirmer pour les interfaces particulières.', capabilities: ['Go', 'Ateliers de code', 'Git', 'Leçons', 'Quiz'] }, run: context => require('../../script').main(context) }],
  ['demo', { metadata: { id: 'demo', name: 'Démonstration', host: 'Local • sans navigateur', description: 'Explorez les commandes sur une session simulée.', capabilities: ['Hors ligne', 'Simulation'] }, run: context => require('./demo.cjs').run(context) }]
]);
function getAdapter(id) {
  const adapter = adapters.get(id);
  if (!adapter) throw new Error('Ce site ne possède pas encore d’adaptateur.');
  return adapter;
}
module.exports = { getAdapter, listAdapters: () => [...adapters.values()].map(adapter => adapter.metadata) };
