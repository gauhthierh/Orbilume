# Ajouter le prochain site

Les adaptateurs enregistrés sont YQuest, 7Speaking, Projet Voltaire et la démonstration. Les formats effectivement pris en charge et les limites des deux connecteurs directs sont documentés dans [THIRD-PARTY.md](THIRD-PARTY.md).

1. Créer `app/adapters/nom-du-site.cjs`.
2. Exporter `async function run(context)` qui retourne un rapport et respecte les commandes d’arrêt/pause.
3. Ajouter son entrée dans la Map d’`app/adapters/index.cjs` : `metadata` avec `id`, `name`, `host`, `description`, `capabilities`, puis `run`.
4. Ajouter l’option correspondante au sélecteur et la carte de l’interface. Les cartes sont volontairement explicites, afin de documenter les actions réellement disponibles.
5. Tester le connecteur avec un compte de test et un site autorisé.

Le contexte fournit :

```js
{
  signal,                 // interruption
  checkpoint,             // à attendre entre deux unités
  onProgress,             // { phase, message, exercisesCompleted, questionBlocksCompleted }
  choose,                 // dialogue de choix, retourne l’objet sélectionné
  chooseCourse,
  maxUnits,               // Infinity pour le mode continu
  quiet: true,
  settings,               // réglages validés, dont délais et progression automatique
  singleStep              // mode une seule activité / transition de tutoriel
}
```

Phases reconnues : `connection`, `navigation`, `instructions`, `assistant`, `insertion`, `validation`. Les événements sont informatifs ; aucune valeur venant d’un site n’est insérée comme HTML dans l’interface.

Un rapport minimal contient `status` (`success`, `error`, `cancelled`), `startedAt`, `finishedAt`, `exercisesCompleted`, `steps`, et `error` si nécessaire. Les rapports sont automatiquement conservés par le gestionnaire de sessions.

Ne pas appeler `process.exit()` dans un nouvel adaptateur, ne pas démarrer de boucle concurrente et ne pas tuer le navigateur de l’utilisateur. Les choix d’authentification et les actions exactes du prochain site seront définis lors de son intégration.
