# Sources examinées pour les connecteurs

Les dépôts publics demandés ont été lus le 22 octobre 2026. Les connecteurs de Studio sont une implémentation locale ciblée de leurs formats de données et interactions. Ils ne chargent ni n'exécutent leurs scripts distants. Aucune extension supplémentaire n'est requise.

| Projet | Fichier étudié | Identifiant du contenu GitHub |
| --- | --- | --- |
| [d3vex/7speaking-bot](https://github.com/d3vex/7speaking-bot) | activity bot - v1 stable.js | f404dac43a7f19029b8a22aeca80ac8752287940 |
| Même dépôt | bot v2 - stable.js | c4061d765c4f8f1870ad7f7335413a0bf142505d |
| [quelquun667/Projet-Voltaire-Solver](https://github.com/quelquun667/Projet-Voltaire-Solver) | ProjetVoltaireExtension/content.js | 7772e59e75b681a72a033012bfe7bd0d5d155569 |
| Même dépôt | ProjetVoltaireExtension/extractor.js | 795b9a9b034aec298d30faf495f3037c30157fc8 |

Les copies de revue sont dans `.verification/repository-review`, hors des fichiers distribués. Le programme n'effectue aucune mise à jour de code depuis GitHub à son démarrage.

## Choix d'intégration

La session habituelle de Comet est réutilisée par CDP, avec `noDefaults: true` sur Windows et macOS. Les plans sont lus et exécutés dans l'ordre par un processus de Studio. Les commandes de pause, reprise et arrêt et les rapports passent par le même gestionnaire que YQuest. Les paramètres de délais et de progression sont enregistrés localement.

La lecture des données chargées par l'application évite une demande à l'Assistant par question. Pour 7Speaking, si les données du quiz d'actualité ne sont pas disponibles dans le composant affiché, une lecture authentifiée `getquiz` est faite depuis la page, une seule fois par activité, puis gardée en mémoire pour la session. Les identifiants de connexion ne sont pas copiés dans les rapports. Aucun envoi direct de réponse par API n'est effectué.

Les modes de dissimulation, erreurs volontaires, changements de titre ou d'URL, modifications de prototypes et boucles de rechargement des scripts d'origine ne sont pas repris. Une réponse ou transition non confirmée provoque un arrêt ; une soumission n'est pas répétée. Un HTTP 429 arrête la session. La vitesse effective sur les comptes réels n'a pas été mesurée : le coût de l'Assistant est supprimé pour ces deux connecteurs, mais la latence du site reste déterminante.

## Formats pris en charge et limites

- **7Speaking** : quiz d'actualité avec choix unique et texte à compléter, entrée dans le quiz depuis un document, étapes Suivant/Continuer. Le bouton Valider peut être initialement désactivé. Les examens TOEIC/TOEFL, réponses multiples, réorganisation et tous les autres formats ne sont pas intégrés. Une fin de quiz arrête proprement la session ; le connecteur ne parcourt pas automatiquement tout le catalogue des thèmes.
- **Projet Voltaire** : entraînements de repérage de faute, absence de faute, identification d'un mot, dictées audio à trous et tableaux Cliquer/Déposer dont les colonnes sont identifiables. Les dictées associent chaque champ affiché à son bloc de phrase et utilisent la correction explicite chargée par le site, avec contrôle du texte saisi avant validation. Aucun clic sur « Je ne peux pas écouter », aucune reconnaissance vocale ni transcription d'un fichier audio n'est utilisé. Sans correction identifiable, le connecteur s'arrête. Les certifications et autres formats audio ne bénéficient pas d'une prise en charge dédiée.
- La sélection 7Speaking reconnaît les cartes du programme personnel et les carrousels d'actualités vidéo/audio, retire les doublons et exclut les cartes masquées ainsi que les examens et les ateliers de vocabulaire non pris en charge. L'ouverture attend l'arrivée sur le document avant de lire son test.
- Voltaire passe automatiquement par le portail du compte, le bouton **ENTRAÎNEMENT** de la carte **Projet Voltaire**, le choix d'un module déverrouillé, puis le bouton **COMMENCER** du niveau. La carte de langue des signes n'est pas utilisée. Les évaluations initiales nécessaires à certains modules ne sont pas lancées automatiquement. Une connexion manquante peut être rétablie avec le compte enregistré dans Studio.
- Les questions sont comptées après un changement d'exercice ou une étape de correction reconnue. Ce compteur indique une prise en compte, pas un taux de bonnes réponses confirmé par la plateforme.
- Le bilan Voltaire « Vous avez réussi ce niveau » est prioritaire sur l'ancien exercice affiché derrière sa fenêtre. La réussite du niveau est conservée dans le rapport. En progression automatique, le programme revient au menu puis utilise son bouton principal pour poursuivre le niveau proposé, tant que la limite d'activités n'est pas atteinte. Un bilan de niveau ne signifie pas que tout le module est terminé.
- Navigation réelle vérifiée le 22 octobre 2026 dans des onglets Comet d'audit ouverts en arrière-plan : portail Voltaire → module Supérieur → niveaux → exercice ; accueil 7Speaking → document d'actualité. Aucun mot, réponse ou bouton de validation d'exercice n'a été cliqué. Le lecteur 7Speaking reconnaît l'entrée du test. Le lecteur Voltaire a signalé un ciblage ambigu ; les correctifs suivants (blocs de plusieurs mots et bouton « pas de faute » imbriqué) sont validés localement, sans seconde vérification sur le compte après la fermeture de Comet. Les résolutions réelles et l'exécution macOS restent à vérifier.
- Vérification complémentaire après reconnexion de l'utilisateur : lecture du vrai exercice Voltaire `/exercice` en mode dictée et du quiz 7Speaking `/quiz/news/13594`. Les lecteurs produisent des plans de réponse précis, sans application de ces plans sur les comptes. Une seule lecture authentifiée du quiz 7Speaking, sans nouvelle tentative, a été nécessaire. Rapport `.verification/learning-navigation/current-exercises.json`. Le chargement des données du quiz est maintenant traité comme une étape de lecture après l'ouverture de son onglet, avant toute sélection de réponse.

Pour lancer : enregistrer le compte dans l'écran Comptes (voir [AUTHENTICATION.md](AUTHENTICATION.md)), ou se connecter manuellement dans Comet, puis sélectionner le connecteur dans Studio, choisir Page actuelle ou une activité visible, régler les délais et lancer. Aucun panneau Assistant n'est nécessaire pour ces deux connecteurs.
