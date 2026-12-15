# Architecture

- `app/main.cjs` : fenêtre Electron, dialogues natifs, contrôle des appels IPC et démarrage des services.
- `app/preload.cjs` : API limitée pour l’interface. Aucune API Node.js dans la page ; contexte isolé, sandbox activée, CSP locale, navigation externe refusée.
- `app/renderer/` : interface HTML/CSS/JavaScript sans framework ni ressource distante.
- `app/sessions.cjs` : une session à la fois, historique, arrêt, récupération après fermeture anormale et journal limité à 500 événements par session.
- `app/worker.cjs` : processus utilitaire indépendant par session. Il reçoit les commandes et transmet les événements structurés.
- `app/control.cjs` : pause coopérative et annulation avec AbortSignal.
- `app/adapters/` : registre des connecteurs. YQuest réutilise `script.js`. La démo est entièrement locale.
- `app/settings.cjs` : validation et sauvegarde atomique des réglages ; CDP limité au loopback.
- `app/connection.cjs` : normalisation commune des adresses CDP et résolution des bundles Comet.app. Utilisé par les réglages, le démarrage et la connexion Playwright.
- `script.js`, `startup.js`, `assistant-panel.js` : moteur existant. Les rapports et sauvegardes sont dirigés vers un dossier utilisateur inscriptible. Le tutoriel est traité avant toute exigence de panneau Assistant.

## Contrat du moteur

`main({ maxUnits, chooseCourse, choose, signal, checkpoint, onProgress, quiet, singleStep })` retourne un rapport. `choose(courses)` fournit le parcours à partir du dialogue de l’application. Le comportement CLI est conservé si cette fonction est omise.

`checkpoint()` est attendu entre deux activités : une pause ne coupe pas une insertion. L’arrêt interrompt les attentes avec `AbortSignal` et ferme la connexion Playwright CDP. Le processus utilitaire peut être terminé si le navigateur ne répond plus, sans tuer le processus du navigateur externe.

Les changements de phase sont envoyés à l’interface. Le compteur d’activités indique les unités réellement terminées ; les démonstrations sont distinguées dans l’historique et exclues du compteur YQuest.

## Distribution

Electron inclut le runtime Node de l’application. `utilityProcess.fork` exécute le moteur à l’intérieur de ce runtime, sans demander un Node système. Go/gofmt et Comet restent des outils externes.

Les fichiers de l’application sont regroupés dans `app.asar`. Le helper C# est copié dans le dossier de données avant sa compilation sous Windows, car un compilateur externe ne peut pas lire les chemins virtuels ASAR. Aucun exécutable `.native` provenant de l’archive initiale n’est lancé par l’application distribuée.

Pour les tests uniquement, `COMET_STUDIO_TEST_DATA` impose un profil temporaire séparé et omet le verrou d’instance unique. La version normale utilise le verrou Electron. `COMET_TEST_NO_SANDBOX` appartient au test de bureau et sert uniquement dans un conteneur de test exécuté en root ; aucun lanceur normal ne désactive la sandbox.
