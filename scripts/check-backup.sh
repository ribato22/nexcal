#!/bin/sh
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -ge 1 ] && [ "$#" -le 2 ] && [ -n "$1" ] ||
  fail 'Penggunaan: sh scripts/check-backup.sh DIREKTORI-CADANGAN [MAKSIMAL-JAM]'
root=$1
max_hours=${2-26}
case "$max_hours" in ''|0*|*[!0-9]*) fail 'Batas usia harus bilangan bulat positif tanpa nol di depan.' ;; esac
case "$root" in -*) root=./$root ;; esac
[ -d "$root" ] || fail 'Direktori cadangan tidak ditemukan.'
CDPATH= cd -P "$root"

# backup.sh publishes directories named with UTC timestamps. Copying a directory
# can update its mtime, so use the same name ordering on the recovery host.
export LC_ALL=C
latest=''
for candidate in nexcal-????????T??????Z-*; do
  [ -d "$candidate" ] || continue
  latest=$candidate
done
[ -n "$latest" ] || fail 'Belum ada cadangan selesai dari backup.sh.'
cd "$latest"
[ -s clinic.dump ] && [ -s backup-started-at.utc ] && [ -s SHA256SUMS ] ||
  fail "Cadangan $latest belum lengkap."

# Check only the two backup files, and require a unique digest for each one.
entries=$(awk '
  NF == 2 {
    name = $2; sub(/^\*/, "", name)
    if (name == "clinic.dump" || name == "backup-started-at.utc") {
      if (length($1) != 64 || $1 ~ /[^a-fA-F0-9]/) exit 1
      seen[name]++; print tolower($1) " *" name
    }
  }
  END { if (seen["clinic.dump"] != 1 || seen["backup-started-at.utc"] != 1) exit 1 }
' SHA256SUMS) || fail "Entri manifest $latest tidak valid atau tidak lengkap."
printf '%s\n' "$entries" | sha256sum -c - >/dev/null ||
  fail "Checksum cadangan $latest gagal."

started=$(cat backup-started-at.utc)
timestamp=$(date -u -d "$started" +%s 2>/dev/null) &&
  [ "$(date -u -d "@$timestamp" +%Y-%m-%dT%H:%M:%SZ)" = "$started" ] ||
  fail "Format waktu UTC di $latest tidak valid."
age=$(( $(date -u +%s) - timestamp ))
[ "$age" -ge 0 ] || fail "Waktu cadangan $latest berada di masa depan."
awk -v age="$age" -v hours="$max_hours" 'BEGIN { exit !(age <= hours * 3600) }' ||
  fail "Cadangan $latest dimulai $started dan sudah melebihi $max_hours jam."
printf 'Cadangan terverifikasi: %s (mulai %s, usia %s jam %s menit).\n' \
  "$latest" "$started" "$((age / 3600))" "$((age % 3600 / 60))"
