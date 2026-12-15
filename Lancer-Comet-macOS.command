#!/bin/bash
# Le .command s’ouvre dans Terminal par double-clic.
# Un premier lancement via « bash fichier.command » répare le droit d'exécution
# perdu lors d'un transfert depuis Windows, sans changer les droits des autres.
/bin/chmod u+x "$0" || echo "Impossible de rendre le lanceur exécutable."
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js 22 ou plus récent est nécessaire : https://nodejs.org/'
  read -r -p 'Entrée pour fermer… ' _
  exit 1
fi
node tools/launch.cjs
result=$?
if [ "$result" -ne 0 ]; then
  read -r -p 'Entrée pour fermer… ' _
fi
exit "$result"
