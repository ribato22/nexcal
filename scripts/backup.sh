#!/bin/sh
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -ge 1 ] && [ -n "$1" ] ||
  fail 'Penggunaan: sh scripts/backup.sh DIREKTORI-TUJUAN [opsi docker compose]'
root=$1
shift
# Resolve the destination without changing the directory used by Compose for its files and .env.
case "$root" in -*) root=./$root ;; esac
umask 077
mkdir -p "$root"
root=$(CDPATH= cd -P "$root" && pwd -P)

compose_file=${COMPOSE_FILE:-}
for option in "$@"; do
  case "$option" in -f|--file|-f?*|--file=*) compose_file=provided; break ;; esac
done
if [ -z "$compose_file" ]; then set -- -f docker-compose.prod.yml "$@"; fi

# Readers only see the final directory once both the archive and its manifest are ready.
stage=$(mktemp -d "$root/.partial-nexcal-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
cleanup() {
  if [ -d "$stage" ]; then
    rm -f "$stage/clinic.dump" "$stage/backup-started-at.utc" "$stage/SHA256SUMS"
    rmdir "$stage"
  fi
}
trap cleanup 0
trap 'exit 1' HUP INT TERM

date -u +%Y-%m-%dT%H:%M:%SZ > "$stage/backup-started-at.utc"
docker compose "$@" exec -T db sh -ec '
  exec pg_dump --format=custom --no-password --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"
' > "$stage/clinic.dump"
docker compose "$@" exec -T db pg_restore --list < "$stage/clinic.dump" > /dev/null
(cd "$stage" && sha256sum clinic.dump backup-started-at.utc > SHA256SUMS)

name=${stage##*/}
dest="$root/${name#.partial-}"
mv -Tn "$stage" "$dest"
[ ! -d "$stage" ] || fail 'Nama cadangan sudah digunakan. Jalankan lagi untuk membuat cadangan baru.'
printf '%s\n' "$dest"
