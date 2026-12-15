# Comptes et connexion automatique

Dans **Comptes**, renseigner l'identifiant et le mot de passe pour YQuest, 7Speaking ou Projet Voltaire, laisser **Connexion automatique** cochée et cliquer sur **Enregistrer ce compte**. Chaque site peut utiliser un compte différent.

Les valeurs sont conservées dans le fichier `.env` du **dossier de données de Comet Studio**. Son chemin est affiché dans cet écran ; **Ouvrir le dossier des données** permet de le retrouver. Les sauvegardes restent disponibles après fermeture de Studio. Pour remplacer un mot de passe, saisir le nouveau ; un champ vide conserve le mot de passe du même identifiant. Changer d'identifiant impose de renseigner son mot de passe. **Supprimer** retire le compte de ce fichier sans déconnecter la session existante de Comet.

Le fichier contient les mots de passe **en clair**, conformément au format demandé. Il ne doit pas être partagé. Il est écrit atomiquement avec les permissions `0600` lorsque le système les applique. Il n'est pas inclus dans les rapports ou les paquets de l'application et les fichiers `.env` sont exclus de Git. Les mots de passe ne sont jamais renvoyés à l'interface lors de la relecture : seul l'état « enregistré » est transmis.

## Fonctionnement

Au lancement d'une session, le connecteur vérifie d'abord si le compte est déjà connecté dans Comet. Il réutilise cette session sans envoyer les identifiants. Si la connexion manque, il utilise le formulaire du site, attend la confirmation puis commence la lecture des activités. Une page d'exercice initiale peut être restaurée après la reconnexion. YQuest effectue aussi cette vérification lors de l'ouverture du catalogue.

Les champs, boutons et destinations des formulaires sont vérifiés avant la saisie. Les domaines autorisés sont explicitement définis dans `app/authentication.cjs`. Les données ne sont pas transmises à l'Assistant. Les journaux et rapports du processus de session masquent aussi les éventuelles occurrences du mot de passe dans un message d'erreur. Les réglages JSON et les variables d'environnement du processus ne contiennent pas les mots de passe : seul le chemin du fichier local est transmis au processus de session.

Le formulaire natif est soumis avec ses champs cachés et protections CSRF. Il n'y a aucun appel direct d'authentification à une API ni suppression des contrôles du site. Un mot de passe refusé, une limite HTTP 429 ou une connexion non confirmée arrête la session ; le programme ne répète pas aveuglément la soumission.

## Connexions prises en charge

- **YQuest** : formulaire e-mail/mot de passe et découverte de la connexion imposée par l'école. Une connexion Microsoft peut ensuite suivre ses étapes identifiant, mot de passe et maintien de session.
- **7Speaking** : formulaire identifiant/mot de passe. Une connexion scolaire annoncée par le formulaire peut conduire vers le domaine Microsoft autorisé.
- **Projet Voltaire** : formulaire identifiant/mot de passe de [compte.groupe-voltaire.fr](https://compte.groupe-voltaire.fr/login), mode mot de passe si un écran par code est affiché, puis retour vers l'entraînement ou lien Projet Voltaire de l'espace de compte.

Un CAPTCHA, une validation sur téléphone, une double authentification ou un fournisseur SSO différent peut encore nécessiter une intervention dans Comet. Stocker un mot de passe ne supprime pas les obligations de sécurité du site. Les identifiants erronés se corrigent depuis **Comptes**, puis la session peut être relancée. La case Connexion automatique peut être décochée pour conserver le compte sans l'utiliser automatiquement.

## Fichier de configuration

Les clés sont `YQUEST_USERNAME`, `YQUEST_PASSWORD`, `YQUEST_AUTO_LOGIN`, `SEVENSPEAKING_USERNAME`, `SEVENSPEAKING_PASSWORD`, `SEVENSPEAKING_AUTO_LOGIN`, `VOLTAIRE_USERNAME`, `VOLTAIRE_PASSWORD` et `VOLTAIRE_AUTO_LOGIN`. Chaque valeur est une chaîne entre guillemets JSON, pour conserver exactement espaces, accents, dièses, guillemets, antislashs et signes dollar. Ce fichier n'est jamais exécuté par un shell.

`.env.example` fournit un modèle vide. Le mode CLI peut lire un `.env` placé à la racine du projet ; l'application utilise celui de son dossier de données via `COMET_CREDENTIALS_FILE`. Un fichier corrompu n'est pas écrasé silencieusement.

Les formulaires publics ont été examinés, puis les scénarios de saisie, soumission, redirection, réutilisation et refus ont été testés sur des pages locales isolées. Aucun compte réel ni mot de passe utilisateur n'a été utilisé et aucune validation réelle de connexion sur Mac n'a été réalisée depuis ce PC.
