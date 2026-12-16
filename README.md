# Orbilume

Une application de bureau en français pour piloter YQuest, 7Speaking et Projet Voltaire avec Comet : tableau de bord, sélection des activités, suivi en direct, pause, arrêt, historique, rapports et réglages. Windows, Linux et macOS. Application indépendante de Perplexity.

## Installer l’application

Les installateurs incluent Electron et Node.js. Vous pouvez télécharger les versions publiées depuis les [Releases d’Orbilume](https://github.com/gauhthierh/Orbilume/releases). Le raccourci Windows s’appelle **Orbilume** et ouvre `Orbilume.exe`. Le dossier de données conserve son nom historique `Comet Studio` afin de retrouver les réglages et rapports des installations existantes.

| Système | Fichier à prendre | Installation |
| --- | --- | --- |
| Windows x64 | `Orbilume-Setup-…-x64.exe` | Ouvrir l’installateur NSIS et choisir le dossier d’installation. |
| macOS Intel et Apple Silicon | `Comet-Studio-…-mac-universal.dmg` | Ouvrir le DMG et glisser Comet Studio dans Applications. |
| Linux x64 | `Comet-Studio-…-linux-x86_64.AppImage` | Rendre le fichier exécutable avec `chmod u+x`, puis l’ouvrir dans une session graphique. |

### Première installation sous Windows

1. Double-cliquez sur `Orbilume-Setup-0.9.6-x64.exe` et choisissez le dossier d’installation. L’installateur crée le raccourci **Orbilume**. Electron, Node.js et les bibliothèques nécessaires au fonctionnement d’Orbilume sont déjà inclus.
2. Si Comet est absent des dossiers d’installation habituels, l’installateur lance automatiquement son téléchargement et son installation via WinGet. Cette étape demande une connexion Internet. Suivez les éventuelles demandes du programme d’installation de Perplexity. Si WinGet est indisponible ou échoue, l’installateur propose d’ouvrir la [page officielle de Comet](https://www.perplexity.ai/comet). La démonstration reste accessible après l’installation d’Orbilume.
3. Lancez **Orbilume**, ouvrez **Intégrations** et essayez **Terrain d’essai**. Pour une session réelle, choisissez votre intégration et connectez le compte correspondant dans Comet. Les vérifications supplémentaires du site, comme un CAPTCHA ou une double authentification, se terminent dans le navigateur.

L’installation interactive réutilise un Comet déjà présent. Les installations silencieuses (`/S`) et les mises à jour d’Orbilume laissent le navigateur en place. Si Comet est installé dans un autre dossier, indiquez son exécutable dans **Réglages**. Go est requis uniquement pour les ateliers qui utilisent `gofmt`.

### Mises à jour et publication GitHub

Sous Windows, Orbilume vérifie le canal au démarrage puis toutes les cinq minutes pendant son exécution. Il télécharge la nouvelle release stable et attend la fin des sessions, connexions et dialogues de fichiers avant de redémarrer. Les comptes, réglages et rapports restent dans le profil utilisateur. **Réglages → Rechercher une mise à jour** permet aussi de vérifier le canal à la demande. Sur macOS et Linux, le contrôle périodique reste à quatre heures et l’installation se lance depuis les réglages.

- Pour installer localement, prenez le `.exe` dans **Release-Windows**. Les deux autres fichiers du dossier, `latest.yml` et la `.blockmap`, servent au canal de mise à jour.
- Pour publier, travaillez à la racine du checkout GitHub, où se trouvent `package.json` et `.github`. Poussez la version sur `main` pour déclencher les vérifications et la construction. Téléversez les fichiers de **Release-Windows** dans la release GitHub correspondante, ou activez la publication automatique du workflow. Les fichiers de **Release-Windows** appartiennent aux **Releases** GitHub.
- Le canal public fonctionne sans compte ni jeton GitHub. Si votre installation était configurée pour le dépôt privé, installez une fois une version publique (à partir de 0.9.4) manuellement pour passer au canal public.

### Mode AFK

Choisissez un site, sélectionnez **AFK**, puis indiquez une durée en minutes ou en heures. Orbilume ouvre un onglet en arrière-plan et actualise l’accueil toutes les cinq minutes. Si le site demande une connexion, l’onglet reste ouvert et l’actualisation attend la reconnexion. Le mode s’arrête à l’échéance ou à la fermeture de l’onglet. L’arrêt ferme l’onglet AFK. Ce mode ne lance aucun exercice.

Pour 7Speaking avec un compte Ynov, terminez le SSO dans Comet avant de lancer la session. Si votre établissement vous a fourni un identifiant 7Speaking de type `ynov_XX1234`, vous pouvez l’utiliser dans **Comptes enregistrés**.

Sur YQuest, si Comet affiche « Saisie automatique refusée », réalisez l’exercice manuellement. Pour préparer l’Assistant sans interruption pendant la session, ouvrez son panneau dans l’onglet YQuest avant de lancer Orbilume.

## Lancer depuis les sources

Installer [Node.js 22 ou plus récent](https://nodejs.org/) et placer les sources dans un dossier accessible en écriture.

| Système | Lanceur |
| --- | --- |
| Windows (Invite de commandes) | Double-clic sur `Lancer-Comet-Windows.cmd` |
| Windows (PowerShell) | Clic droit sur `Lancer-Comet-Windows.ps1`, « Exécuter avec PowerShell » (selon la politique PowerShell de la machine) |
| macOS | `chmod u+x Lancer-Comet-macOS.command`, puis double-clic |
| Linux | `sh Lancer-Comet-Linux.sh` |

Le premier lancement télécharge les composants nécessaires via npm. Les suivants réutilisent l’installation. Chaque système doit installer ses propres dépendances.

Sous Windows, le lanceur utilise son propre dossier quel que soit le répertoire courant. Si le démarrage échoue, relevez le message de la console ou de la boîte de dialogue. Vérifiez que le profil indiqué est accessible en écriture et que `sessions` est un dossier. Conservez une copie des données avant toute réparation du profil.

Alternative, dans ce dossier :

```sh
npm ci
npm start
```

## Première session

Pour enregistrer les comptes **YQuest, 7Speaking et Projet Voltaire**, ouvrir **Comptes**, saisir les identifiants et mots de passe puis enregistrer chaque compte. Studio les conserve dans un fichier `.env` local dont le chemin est affiché et les utilise pour reconnecter le site choisi au lancement d'une session. Une session déjà active est réutilisée. Les mots de passe sont stockés en clair dans ce fichier, sans être affichés lors de la relecture ni inclus dans les rapports. CAPTCHA et double authentification peuvent encore demander votre intervention. Voir [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md).

1. Dans **Intégrations**, choisir **Terrain d’essai** pour une démonstration qui n’interagit avec aucun site.
2. Ouvrir [Comet](https://www.perplexity.ai/comet), puis se connecter au site choisi. Pour YQuest, se connecter également à Perplexity dans le navigateur.
3. Pour les exercices Go, installer [Go](https://go.dev/dl/) : `gofmt` doit être disponible. Son chemin peut être renseigné dans les réglages. Go n’est pas nécessaire pour ouvrir l’application ni pour la démonstration.
4. Dans **Bien démarrer**, cliquer sur **Ouvrir / connecter Comet**. S’il était déjà ouvert sans CDP, le quitter entièrement puis recommencer. **Sur Mac : Comet > Quitter Comet (⌘Q)** ; fermer uniquement les fenêtres ne suffit pas.
5. Le mode **Automatique** ouvre le panneau **Assistant** dès la connexion à YQuest, avant le choix du parcours, sur Windows comme sur Mac. Cette préparation n'envoie aucune requête. Sur Mac, les autorisations système initiales peuvent être demandées ; le mode Manuel reste disponible.
6. Choisir **Page actuelle** ou **Choisir un parcours**, puis **Lancer la session**.

Le mode **Choisir un parcours** affiche les parcours accessibles du compte. Choisir « Participer » entraîne l’inscription au parcours, avec la difficulté Facile comme dans le projet d’origine.

**Une activité** traite un exercice, un quiz ou un bloc de leçon. Si le tutoriel « CLIQUER POUR COMMENCER » est présent, ce mode effectue uniquement la transition du tutoriel, sans demander de solution à l’assistant. **En continu** poursuit le parcours jusqu’à la fin ou votre arrêt.

## Compatibilité réelle

| Fonction | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Interface, démo, réglages, historique, rapports | Vérifiés sur Windows | Paquet prévu | Paquet prévu |
| Recherche automatique du navigateur Comet | Oui | Oui | Emplacement explicite si une installation compatible existe |
| Ouverture du panneau natif Assistant | Automatique ou manuelle | Automatique ou manuelle, avec autorisation initiale de macOS | Manuelle dans un Comet compatible |
| Automatisation YQuest | Avec Comet + session connectée | Avec Comet + session connectée | Dépend de la disponibilité d’un Comet compatible |

Sur Linux, les réglages permettent de sélectionner un exécutable compatible CDP et son profil. L’utilisation des comptes Voltaire et 7Speaking avec Chromium sous Linux reste à valider. YQuest exige le panneau Assistant de Comet. Pour une connexion passant par un tunnel déjà configuré, l’adresse exposée à l’application doit rester locale.

Le résolveur **Go** et son contrôle par `gofmt` sont conservés. Les ateliers JavaScript, TypeScript/TSX, Python, SQL, HTML et CSS ont un traitement distinct lorsqu’ils exposent un éditeur reconnu et des fichiers identifiables. Les éditeurs `textarea.input-textarea`, les onglets HTML/CSS, les fichiers racine des sessions React/FastAPI et le modèle public Monaco de PostgreSQL sont pris en charge. Le moteur lit les fichiers complets, demande un plan JSON avec leurs noms exacts, sauvegarde les originaux et ne modifie que les fichiers demandés. Il relit chaque fichier après changement d’onglet et attend un bilan positif de YQuest. Les refus donnent lieu à deux corrections au maximum ; les erreurs de connexion et l’arrêt utilisateur ne rejouent pas les actions. Les tests locaux vérifient les interfaces représentatives ; ils ne garantissent pas la réussite de tous les exercices réels.

L’**atelier Git simulé de YQuest** dispose d’un traitement distinct : lecture du cours, des fichiers complets et de l’état du dépôt, puis actions de l’Assistant dans leur ordre exact. Le moteur peut ouvrir, modifier et enregistrer les fichiers dans l’éditeur du simulateur avant de saisir les commandes Git et vérifier le bilan. Les commandes ne sont jamais exécutées dans le terminal du système. Les leçons et quiz utilisent les interfaces prises en charge par le projet fourni. Les mini-jeux, les diagrammes graphiques, les projets avec téléchargement ou les éditeurs différents ne sont pas déclarés compatibles sans test de leur interface.

En cas de limite HTTP **429**, la lecture du catalogue respecte `Retry-After` et attend avant de réessayer, au plus trois lectures. Une attente annoncée supérieure à cinq minutes est signalée dans le rapport. Ces reprises n’englobent jamais l’inscription, l’édition ou la soumission. Pendant une activité, une réponse 429 suspend la suite par un diagnostic `YQUEST_RATE_LIMITED`, sans rejouer la réponse ou changer de serveur VPN. Le diagnostic figure dans `selection.catalog.network` ou `network` ; une fausse page d’accès après une réponse 429 n’est pas assimilée à un problème de rattachement à l’école.

La lecture des consignes distingue les contenus projetés Go/JavaScript et PostgreSQL, le panneau HTML/CSS et le volet « Consigne » des sessions React/FastAPI. Elle ouvre le volet replié avant de lire son contenu, sans prendre le cours ou la solution cachée pour un énoncé. Le nom de fichier unique peut être une étiquette désactivée ; le moteur ne tente plus de cliquer dessus. Monaco est lu via son modèle complet et saisi avec les mêmes délais variables que les autres éditeurs, sans modifier son textarea IME.

Les ateliers HTML/CSS utilisent « Rafraîchir l’aperçu ». PostgreSQL exécute une seule fois le nouveau script puis utilise « Valider l’exercice » ; la correction reçoit l’état affiché de la base et doit tenir compte des instructions déjà exécutées. Les étapes des tutoriels SQL Genesis et TypeScript Chloé sont reconnues séparément. Lorsqu’une session FastAPI indique un module Python manquant, le moteur demande son installation au terminal virtuel de cet atelier, puis attend la confirmation et le rechargement du code. Le nom est contrôlé, une même commande n’est pas rejouée et YQuest applique sa liste de paquets autorisés ; aucune installation n’est lancée sur l’ordinateur. Un refus produit `YQUEST_DEPENDENCY_REQUIRED`. Les arborescences dont le chemin complet n’est pas identifié, les mini-jeux et les projets avec livrable demandent encore une intervention ou un adaptateur spécifique. Un format inconnu produit un diagnostic explicite avant d’être traité comme du Go.

La commande `npm run test:offline` vérifie les interactions dans un navigateur invisible, avec un profil de test isolé et le réseau des pages bloqué. Elle ne se connecte pas au Comet de l’utilisateur. Elle utilise Chromium Playwright s’il est installé, sinon le binaire Comet déjà présent. Un autre binaire compatible peut être donné avec `COMET_OFFLINE_BROWSER`. La commande `node --test script.integration.test.js`, réservée à une vérification explicitement autorisée, utilise encore le Comet connecté sur le port 9222.

## Commandes et données

### 7Speaking et Projet Voltaire

Dans **Intégrations**, choisir le site, puis se connecter à son compte dans Comet et ouvrir un entraînement. **Page actuelle** reprend cet onglet ; **Choisir un parcours** propose les liens/cartes d'entraînement visibles dans l'onglet. Si plusieurs onglets du site sont ouverts, Studio les propose au choix. Les délais minimum/maximum et le passage automatique à la suite se règlent sur le tableau de bord et sont conservés. Les deux connecteurs utilisent les données chargées par le site, sans panneau Assistant ni extension supplémentaire.

Dans le catalogue Voltaire, **Choisir un parcours** permet de sélectionner la révision d’un module terminé quand le site affiche **Réviser** pour un entraînement. Le même sélecteur propose la validation des niveaux lorsqu’elle est identifiée dans le catalogue. Le moteur traite les formats de question reconnus et conserve un rapport s’il doit s’arrêter. Le test blanc d’Orthotypographie et les évaluations initiales d’Expression et de Courriel sont proposés dans **Choisir un parcours**. Sélectionner une épreuve chronométrée lance sa tentative. Le moteur s’arrête avec un diagnostic si la question ne correspond pas à un format reconnu. Ces parcours ont été vérifiés avec des données simulées. Le rapport identifie également les parcours hors forfait.

7Speaking passe « Votre interface d’étude » et le panneau « Quelques précieux conseils » avant d’ouvrir le test de compréhension. Depuis le catalogue, il suit l’aperçu du document sélectionné et les documents ouverts dans un nouvel onglet. Si une commande est déplacée avant le clic, le moteur la relit et vérifie qu’il s’agit de la même commande. Si elle reste bloquée, le rapport indique où reprendre. Les exercices reconnus comprennent les choix uniques, les choix multiples dont la sélection est vérifiable et les réponses à compléter. Projet Voltaire prend en charge le repérage de faute, le mot à identifier, les dictées audio à trous et certains tableaux. Une question est comptée après confirmation d’une transition par le site. Les examens TOEIC/TOEFL et les formats inconnus demandent une intervention. Le mode **Toutes les activités** passe aux activités accessibles du catalogue reconnu. Le choix **Durée** sélectionne ce mode pour YQuest, 7Speaking et Projet Voltaire. Les trois intégrations peuvent fonctionner en parallèle, avec un suivi, une limite de temps et des commandes propres à chaque session. En mode **Toutes les activités**, YQuest ouvre un onglet dédié et enchaîne les parcours déjà rejoints. Les activités qui exigent un geste manuel sont signalées dans le rapport. YQuest conserve son panneau Assistant.

Si une connexion expire, la reprise utilise l’onglet de la session lorsque le parcours peut être identifié. Si le site ouvre lui-même un onglet de connexion ou de document, Orbilume l’utilise et ferme l’ancien onglet uniquement s’il l’avait créé. Une réponse dont la prise en compte reste incertaine ne sera pas rejouée automatiquement.

En complément des simulations, les vérifications Windows sur les comptes autorisés ont couvert l’ouverture de la vidéo de Guzman sur 7Speaking, le test blanc d’Orthotypographie, les évaluations initiales d’Expression et de Courriel ainsi que la validation des niveaux 8 à 10 de Supérieur. Les détails, limites et références figurent dans [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md). Le bilan de couverture YQuest est dans [docs/PLATFORM-AUDIT.md](docs/PLATFORM-AUDIT.md).

- **Pause** : prend effet au prochain point de contrôle. YQuest termine l'activité en cours ; les connecteurs 7Speaking/Voltaire contrôlent aussi la pause entre les actions d'une question.
- **Reprendre** : continue la même session.
- **Arrêter** : demande l’interruption, déconnecte le moteur et le termine au plus tard après quelques secondes. Une saisie en cours peut rester partielle ; le contrôle de récupération du script est conservé.
- **Fermer la fenêtre** : arrête la session en cours. Comet reste ouvert.
- **Historique** : consultation et export JSON. Les sessions interrompues sont identifiées au lancement suivant.
- Les raccourcis **Ctrl/⌘ + Entrée** et **Ctrl/⌘ + ,** lancent une session et ouvrent les réglages.

Le dossier utilisateur de Comet Studio est accessible depuis **Réglages** et reste distinct du dossier d’installation. Chaque session y conserve son `session.json`, son rapport et ses sauvegardes de code. Comet gère les sessions ouvertes dans le navigateur. Les identifiants saisis dans **Comptes** restent dans le fichier `.env` local d’Orbilume. Excluez ce fichier de toute copie destinée à GitHub.

Le mode terminal reste disponible :

```sh
npm run cli
npm run resume
```

Les variables `CDP_URL`, `COMET_EXECUTABLE`, `COMET_USER_DATA_DIR`, `GOFMT_EXECUTABLE`, `COMET_DATA_DIR` et `COMET_ASSISTANT_MODE` peuvent être utilisées en CLI. Dans l’application, les réglages priment.

### Si Comet ne répond pas sur Mac

Dans **Réglages**, utiliser `http://127.0.0.1:9222` pour la connexion CDP. Un lien Markdown copié depuis un rapport est ramené à une adresse simple si toutes ses URL désignent la même adresse locale ; les liens ambigus sont refusés avant de démarrer Comet. La même validation est utilisée par l’interface, le diagnostic et le moteur CLI.

Laisser l’exécutable vide pour la détection automatique, ou sélectionner `/Applications/Comet.app` (le binaire interne est résolu automatiquement). Enregistrer les réglages, quitter Comet avec **⌘Q**, puis utiliser **Bien démarrer > Ouvrir / connecter Comet**. Le panneau Assistant s’ouvre automatiquement sur Mac lorsque le réglage Assistant est Automatique.

Sur Mac, l’ouverture native utilise System Events pour remettre la fenêtre YQuest au premier plan et cliquer sur le bouton Assistant de Comet. Le contenu des pages web est exclu de cette recherche. Si ce bouton est absent, le programme utilise Option+A ; si le clic n’a pas déployé le panneau après huit secondes, il vérifie une dernière fois son état avant d’essayer ce raccourci. Un panneau déjà détecté n’est pas basculé. La détection tient compte du zoom différent entre YQuest et la sidebar ; un panneau superposé doit être visible et avoir le focus. En cas d’échec, `assistantPanel.attempts`, `diagnostics` et `errorCode` du rapport indiquent les méthodes essayées et les dimensions observées. Dans les réglages de Studio, **Ouverture du panneau Assistant** doit être **Automatique**.

macOS peut exiger une autorisation initiale dans **Confidentialité et sécurité > Accessibilité** pour Comet Studio / Electron (ou Terminal en CLI), ainsi que l’autorisation de contrôler **System Events** dans **Automatisation**. Le programme ouvre les réglages si cette permission est refusée et indique `MAC_AUTOMATION_PERMISSION_REQUIRED` dans le rapport. Après cette autorisation système et une nouvelle session, l’ouverture est automatique. Elle ne peut pas être accordée par le script à la place de l’utilisateur. Le [guide Apple sur l’automatisation d’interface](https://developer.apple.com/library/archive/documentation/LanguagesUtilities/Conceptual/MacAutomationScriptingGuide/AutomatetheUserInterface.html) décrit cette exigence.

L’application détecte un Comet déjà actif sans le port demandé et explique immédiatement comment le relancer. Elle ne le ferme pas de force et ne remplace pas son profil. Les nouveaux rapports indiquent un motif de démarrage (`reason`) et un code d’erreur pour distinguer une adresse invalide, un redémarrage nécessaire, un échec de lancement et un délai de connexion dépassé.

La connexion utilise l’option officielle Playwright `noDefaults: true` pour conserver les réglages natifs du contexte Comet. Elle évite notamment `Browser.setDownloadBehavior`, que certaines versions de Comet sur Mac refusent avec « Browser context management is not supported ». Cette option est disponible dans Playwright 1.64.1 fourni par le projet ; aucune modification de `node_modules` n’est nécessaire. Le rapport indique `connection.noDefaults: true`. Voir la [documentation Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp-option-no-defaults).

Si Finder refuse le lanceur `.command` pour manque de privilèges alors que la lecture et l’écriture sont autorisées, il manque probablement le droit d’exécution, distinct de ces deux droits. Ouvrir Terminal, taper `bash` suivi d’un espace, glisser `Lancer-Comet-macOS.command` dans Terminal et appuyer sur Entrée. Ce premier lancement ajoute le droit d’exécution pour le propriétaire du lanceur ; il peut ensuite être ouvert par double-clic. Le lanceur est enregistré avec des fins de ligne Unix et le démarrage direct par `node tools/launch.cjs` répare également ce droit sur Mac. L’autorisation Gatekeeper reste une étape distincte, si macOS la demande.

### Si la lecture de la page expire après 60 secondes

Pour les exercices Go, le moteur déplie si nécessaire la documentation, sélectionne **Consignes** et attend le texte de `[wbDocsInstructions]`. Il préserve les anciennes interfaces, mais ne remplace jamais les Consignes attendues par le cours ou le texte de l'éditeur. Un chargement qui ne se termine pas est décrit par `steps.instructions` et le code `YQUEST_INSTRUCTIONS_NOT_READY`. La lecture a été vérifiée sur l'exercice Algorithmie 1216 à deux largeurs de fenêtre, sans modifier ni soumettre son code.

Le terminal Git (`Commande du terminal`) est reconnu comme une activité distincte des éditeurs Go et des QCM. Une reprise sur un bilan Git réussi utilise son bouton « Exercice suivant ». Un plan, un remplacement de texte ou une commande refusés peuvent être corrigés au plus deux fois, avec les fichiers et l’état actualisés du simulateur. Le moteur sauvegarde le contenu initial de chaque fichier modifié, utilise les délais variables existants et contrôle les remplacements exacts. Après Enregistrer, il ferme puis rouvre le fichier pour confirmer son contenu avant toute commande suivante ; un échec d’enregistrement bloque le commit. Les anciennes réponses `commands` restent acceptées, et les nouvelles réponses `actions` peuvent alterner édition et commandes. Les commandes, les sauvegardes, les modifications (`fileEdits`) et la confirmation de YQuest figurent dans `steps.git` du rapport.

Si une page reste non reconnue ou bloquée, le rapport indique maintenant `YQUEST_PAGE_NOT_READY` et `pageState` contient l’adresse, le titre, le texte et les contrôles visibles pour identifier l’interaction manquante.

Les confirmations Git de changement de branche, comme `Switched to branch 'main'`, ne sont plus assimilées à un échec lorsqu’elles apparaissent sur stderr. Les véritables erreurs restent bloquantes. Si l’Assistant retourne un plan valide vide (`actions: []` ou `commands: []`), le moteur passe à Vérifier : seule l’acceptation de YQuest confirme la réussite, sans rejouer les actions déjà faites.

Si Comet remplace un onglet pendant son démarrage, le moteur ignore la référence fermée, relit la liste des pages et attend jusqu’à 15 secondes la restauration de YQuest. Une interruption de la connexion initiale autorise au plus trois connexions CDP successives. La sélection, l’inscription et les réponses aux exercices restent en dehors de ces reprises. Les détails figurent dans `connection.attempts` du rapport (ou `steps.connection` si le démarrage échoue).

### Si une réponse QCM est invalide ou si les parcours tardent à apparaître

Le moteur redemande automatiquement une réponse complète à l’Assistant lorsqu’un JSON, un choix, une option ou une justification est invalide. Il transmet l’erreur exacte et conserve l’énoncé : trois essais au maximum, dans l’ordre, sans saisir de réponse avant validation du plan complet. Les tentatives figurent dans `steps.quizAnswers` ou `steps.lessonAnswers` du rapport JSON. L’arrêt demandé par l’utilisateur et les erreurs de connexion restent prioritaires.

Pour charger les parcours, Orbilume journalise séparément l’ouverture du tableau de bord, la page des parcours et la lecture des inscriptions. Il attend les boutons des modules déjà commencés, mais un libellé inconnu ne bloque plus la liste. Si des cartes restent incomplètes après 15 secondes, les parcours accessibles sont proposés ; les cartes écartées et l’état partiel sont conservés dans `selection.catalog`. Si aucun parcours n’est accessible, un message explicite remplace l’attente. Chaque navigation est limitée à 30 secondes.

## Construire les versions distribuables

```sh
npm ci
npm run check
npm test
npm run build:win
npm run build:linux
npm run build:mac
```

Les fichiers sont générés dans `dist/`. Construire les installateurs sur le système correspondant. Les cibles sont NSIS et ZIP sous Windows, AppImage sous Linux, et DMG et ZIP sous macOS. Pour Mac, utiliser `npm run build:mac -- --universal` pour le paquet qui couvre les deux architectures.

Le workflow GitHub Actions valide les pushes sur `main` et les demandes de fusion. Un changement de version stable sur `main` déclenche une publication après l’ensemble des contrôles et les builds. La signature et la notarisation Apple sont requises pour cette publication. La configuration et les vérifications de livraison figurent dans [docs/PUBLICATION.md](docs/PUBLICATION.md).

## Validation et extension

- `npm test` : tests existants du moteur et nouveaux tests du contrôle de session, de la configuration, de la persistance et des chemins multiplateformes. Go/gofmt requis pour les tests du résolveur Go.
- `npm run test:desktop` : test de la vraie fenêtre Electron avec la démonstration, un profil temporaire et sans connexion aux comptes. Une session graphique est nécessaire ; sous Linux CI, utiliser Xvfb.
- `npm run test:catalog` : test dans une fenêtre Electron isolée des inscriptions retardées, des libellés inconnus, d’une carte bloquée et de la sélection d’un parcours. Toutes les pages YQuest sont simulées ; aucun compte n’est modifié.
- `npm run test:offline` : scénarios navigateur YQuest, Voltaire et 7Speaking avec données simulées.
- `npm run test:update:win` : installation NSIS et mise à jour via un serveur local Windows, avec deux paquets et un profil de vérification temporaires.
- `npm run check` : contrôle syntaxique des fichiers JavaScript.

Les versions distribuées doivent être testées sur les systèmes correspondants. Voir [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) et [docs/ADAPTERS.md](docs/ADAPTERS.md).

### Mises à jour depuis GitHub

L’installateur Windows utilise les versions publiées dans **GitHub Releases**. Le [guide de publication](docs/PUBLICATION.md) décrit le build Windows, la publication après un push sur `main` et le contrôle du canal public.

## Signalement d’erreurs

Le signalement est activé par défaut dans la version installée. Pour le couper, ouvrez **Réglages → Signalement d’erreurs** et décochez **Envoyer les erreurs techniques à Sentry**. Ce choix est conservé après redémarrage et annule les requêtes en cours.

Chaque événement contient l’heure, la version d’Orbilume, la famille du système, le composant, l’intégration et une catégorie d’erreur prédéfinie. Sentry regroupe ainsi les incidents similaires. Orbilume n’envoie ni comptes, ni identifiants d’installation, ni URL consultées, ni captures, ni textes d’exercices, ni rapports détaillés. Le projet Sentry est privé et configuré pour écarter les adresses IP et les données de localisation des événements. Les rapports complets restent accessibles dans l’historique local.
