# Audit YQuest et prise en charge

Bilan consolidé le 22 octobre 2026, à partir des captures conservées dans `.verification/platform-audit`. Visites en arrière-plan, démarrage des exercices autorisé, aucune réponse ni solution soumise pendant cet audit. Les rapports d'origine ne sont pas réécrits.

| Parcours | Modules | Activités inventoriées | Pages visitées |
| --- | ---: | ---: | ---: |
| Git : versionner son code | 8 | 42 | 15 |
| Algorithmie | 8 | 30 | 15 |
| HTML & CSS : Studio Pixel | 13 | 62 | 17 |
| Bases de Données SQL B2 : MediSync | 8 | 46 | 15 |
| Bases de Données SQL B1 : MediSync | 10 | 93 | 19 |
| React & TypeScript : Architecte d'interfaces | 10 | 77 | 18 |
| Python Backend & FastAPI : Antre du Dragon | 7 | 53 | 13 |
| Challenge Javascript 1 : Les bases du JS | 9 | 34 | 18 |
| Challenge Javascript 2 : Spécial DOM | 3 | 14 | 6 |
| Python Space Coder | 7 | 34 | 14 |
| Les bases de Go | 6 | 27 | 6 |
| Total | 89 | 512 | 156 |

Chaque module a été visité avec des représentants des types d'activité disponibles. Cela ne constitue pas un test de résolution de chacune des 512 activités. Certains premiers relevés contiennent un écran d'introduction ou un délai expiré ; leurs statuts bruts restent dans background-audit.json.

Les fonctions réelles de lecture du moteur ont été vérifiées sur sept pages : HTML/CSS, MySQL, PostgreSQL, React/TSX, FastAPI/Python, tutoriel TypeScript et tutoriel SQL. Les sept extractions de consignes et de fichiers sont réussies ; aucun contenu de code n'a changé. Les empreintes et diagnostics sont dans reading-verification.json.

## Adaptations

- Consignes projetées, panneaux historiques et panneaux des sessions React/FastAPI ; sélection explicite et absence de repli vers le cours.
- Fichiers multiples et modèle public Monaco, conservation des fichiers non modifiés, contrôle exact avant validation.
- Go, JavaScript/TypeScript, TSX, Python, HTML/CSS et SQL ; résultats propres aux ateliers, refus explicites et corrections bornées.
- SQL exécuté une seule fois avant la validation ; une exécution non confirmée n'est jamais répétée automatiquement.
- Dépendances Python manquantes : terminal du simulateur uniquement, noms limités et sans répétition d'installation.
- Erreurs HTTP 429 : arrêt ou attente imposée sur les seules lectures autorisées, aucun changement de VPN automatique.
- Défilement indépendant des trames d'animation ; mouvement de souris conservé et cible contrôlée avant le clic.

## Limites constatées

Quatre parcours sont verrouillés : Projet en Go RED, Game Predictor AI, Ma première app mobile, Mon premier site e-commerce. Les mini-jeux (Aim Trainer, Selector Rush, Flex Coffee, Motion Rush), projets libres et Dojo Python ne sont pas automatisés : le moteur s'arrête avec un diagnostic. Les diagrammes et autres contrôles graphiques particuliers ne bénéficient pas d'une garantie de résolution. Un chemin de fichier imbriqué doit être identifié sans ambiguïté.

Les installations de dépendances, écritures et validations ont été testées sur des simulateurs locaux ; aucune validation réelle de ces nouveaux ateliers n'a été effectuée pendant l'audit. Le fonctionnement réel sous macOS reste à vérifier sur un Mac.

Rapport synthétique lisible par programme : `.verification/platform-audit/coverage.json`.
