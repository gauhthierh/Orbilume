#!/usr/bin/env sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22 ou plus récent est nécessaire : https://nodejs.org/' >&2
  exit 1
fi
exec node tools/launch.cjs
