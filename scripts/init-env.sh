#!/bin/sh
set -eu

if [ "$#" -gt 1 ] || [ -z "${1-.env}" ]; then
  echo 'Penggunaan: sh scripts/init-env.sh [path-ke-.env]' >&2
  exit 1
fi

destination=${1-.env}
case "$destination" in
  /*) ;;
  *) destination=./$destination ;;
esac
script_dir=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
umask 077
temp=$(mktemp "$(dirname "$destination")/.nexcal-env.XXXXXXXX")
trap 'rm -f "$temp"' 0
trap 'exit 1' HUP INT TERM

# Write secrets directly into the private file, keeping them out of process arguments.
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    POSTGRES_PASSWORD=*|AUTH_SECRET=*)
      printf '%s=' "${line%%=*}"
      openssl rand -hex 32
      ;;
    *) printf '%s\n' "$line" ;;
  esac
done < "$script_dir/../.env.production.example" > "$temp"

# On Linux, ln -T fails atomically for any existing target, including a directory symlink.
if ! ln -T "$temp" "$destination"; then
  echo 'Gagal membuat konfigurasi. Gunakan nama baru atau buka konfigurasi yang sudah ada.' >&2
  exit 1
fi
printf 'Konfigurasi dibuat di %s. Periksa URL publik dan zona waktu praktik.\n' "$destination"
