# Publication d’Orbilume

## Dépôt et versions

La configuration de l’installateur Orbilume vise le dépôt public `gauhthierh/Orbilume`. Le workflow configure le canal à partir du dépôt qui l’exécute. Le manifeste Windows se trouve dans `dist/win-unpacked/resources/app-update.yml`.

1. Ouvrez la racine du checkout GitHub, où se trouvent `package.json` et `.github`. Contrôlez `git status` avant de committer.
2. Pour publier la version livrée, committez les sources avec la version déjà inscrite dans `package.json` et `package-lock.json`. Pour les versions suivantes, exécutez `npm version patch --no-git-tag-version` avant le commit. Dans la série 0.x, la version doit être supérieure à la dernière release 0.x. Une release 2.x conservée dans l’historique ne bloque pas la publication. Un push qui conserve la version déjà publiée lance les vérifications sans remplacer la release.
3. Poussez les sources sur `main`, puis créez la release GitHub avec le tag `v0.9.6` pour cette livraison. Cochez **Set as latest release** et publiez la release, sans activer **This is a pre-release**. C’est cette release que le client Orbilume consulte. Joignez le `.exe`, sa `.blockmap` et `latest.yml` depuis `Release-Windows`. Pour la publication par GitHub Actions, déclenchez **Valider et distribuer Orbilume** avec **publish** et **windows_only** cochés. La variable Actions `ORBILUME_PUBLISH_WINDOWS_ON_PUSH=true` active la publication Windows automatique lors d’un push qui incrémente la version.
4. Le workflow publie l’installateur NSIS, sa blockmap et `latest.yml` dans une release GitHub. Gardez ces fichiers ensemble dans la release GitHub. Le binaire Windows dépasse la limite des fichiers d’un commit Git. Décochez **windows_only** si vous souhaitez une release multiplateforme et disposez des secrets de signature macOS requis.

Les installations 2.x ne téléchargent pas automatiquement une version 0.x. Installez manuellement l’installateur 0.x pour rejoindre cette série. L’identité de l’application et le dossier de données sont conservés. Une fois sur la série 0.x, les mises à jour suivantes reprennent normalement.

Pour vérifier uniquement Windows dans **Actions**, déclenchez le workflow avec **windows_only** coché et **publish** décoché.

Pour construire localement sans envoyer d’artefacts, utilisez `npm ci`, puis `npm run build:win -- --publish never`.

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

La commande `npm run test:update:win` construit deux paquets NSIS temporaires et utilise un canal HTTP en boucle locale. Elle vérifie le passage à la version suivante dans une installation isolée et relit les réglages et l’historique. Le test modifie uniquement le code de sa copie temporaire pour autoriser le canal local dans un profil de vérification. Il retire son installation d’essai en fin de parcours. Si le disque système manque d’espace, définissez `COMET_UPDATE_TMP` sur un dossier d’un disque disposant de plusieurs gigaoctets avant de lancer cet essai.

Le dépôt public permet les mises à jour sans compte ni jeton GitHub. Les installations configurées pour le dépôt privé doivent installer manuellement une version publique (à partir de 0.9.4). Sous Windows, Orbilume vérifie le canal au démarrage puis toutes les cinq minutes. Il télécharge la dernière version stable et attend la fin des sessions ouvertes avant de redémarrer pour l’installer. **Réglages → Rechercher une mise à jour** permet de vérifier le canal à la demande. Le jeton utilisé en interne par GitHub Actions sert à publier la release.

Pour valider le canal GitHub, utiliser deux versions successives d’un dépôt de préproduction avec la même identité de signature. Installer la plus ancienne sur le système cible, enregistrer un réglage et créer un rapport de démonstration. Après publication de la suivante, la télécharger depuis les réglages, tenter l’installation pendant une session, puis terminer la session et installer. Vérifier la version, les réglages et le rapport au redémarrage. Sur Linux, tester une AppImage conservée à un emplacement accessible en écriture. Sur macOS, refaire l’essai sur Intel et Apple Silicon.

## Contenu de la source distribuée

Le code d’origine porte la mention `UNLICENSED` en attendant la décision de publication. Les dépendances gardent leurs propres licences. Les notes de provenance et les avis des composants tiers restent à vérifier avant l’envoi public. Exclure les profils, les fichiers `.env` réels, les rapports d’exécution, les captures, les caches, les copies de revue et les sorties de compilation, y compris de tout historique qui serait publié.

## Signalement technique

Le DSN public dans le manifeste indique uniquement où déposer les événements. Il ne donne aucun accès au tableau de bord. Pour construire vers un autre projet Sentry sur GitHub Actions, configurez la variable de dépôt `ORBILUME_SENTRY_DSN`. Dans le projet Sentry, activez la suppression des adresses IP et le filtrage des données sensibles. Ajoutez une règle de suppression de toutes les valeurs sous `$user.geo.**` pour écarter la localisation dérivée par Sentry. Le tableau de bord reste privé. Les jetons d’administration et les codes de connexion ne doivent jamais être ajoutés au dépôt ni à un installateur.
