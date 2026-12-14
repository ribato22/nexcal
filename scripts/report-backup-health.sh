#!/bin/sh
set -eu
export LC_ALL=C

fail() { printf '%s\n' "$1" >&2; exit 1; }
[ "$#" -eq 2 ] && [ -n "$1" ] && [ -n "$2" ] ||
  fail 'Penggunaan: sh scripts/report-backup-health.sh DIREKTORI-CADANGAN DIREKTORI-STATUS'
root=$(realpath -m -- "$1")
status=$(realpath -m -- "$2")
[ "$root" != / ] && [ "$status" != / ] && [ ! -L "$2" ] ||
  fail 'Pilih direktori khusus untuk status.'
case "$status/" in "$root/"*) fail 'Pisahkan direktori status dan cadangan.' ;; esac
case "$root/" in "$status/"*) fail 'Pisahkan direktori status dan cadangan.' ;; esac

# Only this directory is mounted into the app. Never include dumps or logs.
[ -d "$status" ] || (umask 066 && mkdir -- "$status")
for entry in "$status"/* "$status"/.[!.]* "$status"/..?*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  case "$entry" in
    "$status/backup.json"|"$status"/.backup-????????)
      [ -f "$entry" ] && [ ! -L "$entry" ] && continue ;;
  esac
  fail 'Direktori status hanya boleh berisi laporan NexCal.'
done

# Use check-backup.sh's ordering and reject links or special files before hashing.
latest() {
  selected=''
  for candidate in "$root"/nexcal-????????T??????Z-*; do
    [ -d "$candidate" ] || continue
    selected=$candidate
  done
  [ -n "$selected" ] && [ ! -L "$selected" ] || return 1
  printf '%s\n' "$selected"
}
verify() {
  dir=$(latest) || return 1
  for file in "$dir/clinic.dump" "$dir/backup-started-at.utc" "$dir/SHA256SUMS"; do
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
  done
  stamp="$dir/backup-started-at.utc"
  [ "$(wc -c < "$stamp")" -le 21 ] || return 1
  started=$(cat "$stamp") || return 1
  timestamp=$(date -u -d "$started" +%s) || return 1
  [ "$(date -u -d "@$timestamp" +%Y-%m-%dT%H:%M:%SZ)" = "$started" ] || return 1

  # Allow verification of old archives so we can distinguish stale from corrupt.
  hours=$(( ($(date -u +%s) - timestamp) / 3600 + 1 ))
  sh "$(dirname "$0")/check-backup.sh" "$root" "$hours" >/dev/null || return 1
  [ "$(latest)" = "$dir" ] && [ "$(cat "$stamp")" = "$started" ] || return 1
  printf '%s\n' "$timestamp"
}

state=failed
started_json=null
if timestamp=$(verify 2>/dev/null); then
  now=$(date -u +%s)
  if [ "$timestamp" -le "$now" ]; then
    started_json="\"$(date -u -d "@$timestamp" +%Y-%m-%dT%H:%M:%SZ)\""
    state=ok
    if [ $((now - timestamp)) -gt $((26 * 3600)) ]; then state=stale; fi
  fi
fi

# Atomic rename publishes failed checks too, replacing any prior green report.
umask 077
tmp=$(mktemp "$status/.backup-XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
printf '{"state":"%s","checkedAt":"%s","startedAt":%s}\n' \
  "$state" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$started_json" > "$tmp"
chmod 0644 "$tmp"
mv -Tf "$tmp" "$status/backup.json"
[ "$state" = ok ]
