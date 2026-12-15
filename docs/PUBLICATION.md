# Publication d’Orbilume

## Dépôt et versions

Le workflow `.github/workflows/build.yml` utilise le propriétaire et le nom du dépôt d’exécution pour configurer le canal GitHub. Un build local peut aussi déduire ce canal du remote Git, même avec `--publish never`. Vérifier `dist/win-unpacked/resources/app-update.yml` pour identifier le canal inscrit dans le paquet Windows. Le contrôle automatique est désactivé quand ce fichier est absent. Le workflow suppose que la branche de distribution s’appelle `main`.

1. Valider le contenu à publier et l’identité du propriétaire. La copie de distribution se prépare à partir des sources, avec un historique propre lorsque l’historique d’origine est absent ou contient des données privées.
2. À chaque distribution, augmenter la version stable dans `package.json` et `package-lock.json`, par exemple via `npm version patch --no-git-tag-version`. La version doit dépasser les versions stables déjà publiées. Les pushes et demandes de fusion lancent les contrôles. Déclencher manuellement le workflow avec l’option de publication pour créer une release.
3. Le workflow vérifie les sources, Chromium et Electron, puis construit les paquets sur Windows, Linux et macOS. Les contrôles macOS sont exécutés sur deux architectures, et le paquet universel contient les deux. Les builds transmettent les paquets et métadonnées à un seul job de publication.
4. Le job exige les installateurs et les trois fichiers `latest*.yml`. Il rassemble les fichiers dans une release en brouillon puis la publie comme dernière version stable avec la visibilité du dépôt. Le droit `contents: write` est réservé à ce job.
5. Si un push a échoué avant publication, corriger la cause et relancer ce workflow, ou démarrer manuellement **Publier la version courante de main si elle est nouvelle**. Si un brouillon existe déjà, examiner son commit et ses fichiers avant de le remplacer ou de le publier.

## Signature macOS

Ajouter le certificat Apple Developer ID Application et les identifiants de notarisation dans les secrets Actions du dépôt. Garder la même identité de signature entre les versions distribuées.

| Secret | Valeur |
| --- | --- |
| `MAC_CSC_LINK` | Export `.p12` du certificat et de sa clé privée, encodé en Base64. |
| `MAC_CSC_KEY_PASSWORD` | Mot de passe de l’export `.p12`. |
| `APPLE_API_KEY` | Fichier App Store Connect `.p8`, encodé en Base64. |
| `APPLE_API_KEY_ID` | Identifiant de la clé App Store Connect. |
| `APPLE_API_ISSUER` | Identifiant d’émetteur App Store Connect. |

Les builds de vérification peuvent produire un paquet macOS ad hoc. Les releases exigent une signature Developer ID et un ticket de notarisation vérifiable. Les paquets de vérification Windows sont distribuables uniquement selon la politique de sécurité de la machine cible. Les secrets ne figurent pas dans les sources.

## Vérifier une montée de version

La commande `npm run test:update:win` construit deux paquets NSIS temporaires et utilise un canal HTTP en boucle locale. Elle vérifie le passage à la version suivante dans une installation isolée et relit les réglages et l’historique. Le test modifie uniquement le code de sa copie temporaire pour autoriser le canal local dans un profil de vérification. Il retire son installation d’essai en fin de parcours.

Le canal GitHub configuré nécessite un mode d’accès authentifié pour une release privée. La construction seule ne fournit aucun identifiant au client installé. Les utilisateurs autorisés peuvent télécharger l’installateur depuis GitHub après connexion.

Pour valider le canal GitHub, utiliser deux versions successives d’un dépôt de préproduction avec la même identité de signature. Installer la plus ancienne sur le système cible, enregistrer un réglage et créer un rapport de démonstration. Après publication de la suivante, la télécharger depuis les réglages, tenter l’installation pendant une session, puis terminer la session et installer. Vérifier la version, les réglages et le rapport au redémarrage. Sur Linux, tester une AppImage conservée à un emplacement accessible en écriture. Sur macOS, refaire l’essai sur Intel et Apple Silicon.

## Contenu de la source distribuée

Le code d’origine porte la mention `UNLICENSED` en attendant la décision de publication. Les dépendances gardent leurs propres licences. Les notes de provenance et les avis des composants tiers restent à vérifier avant l’envoi public. Exclure les profils, les fichiers `.env` réels, les rapports d’exécution, les captures, les caches, les copies de revue et les sorties de compilation, y compris de tout historique qui serait publié.
