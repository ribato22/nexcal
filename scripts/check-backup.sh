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
[ ! -L "$latest" ] || fail "Direktori $latest berupa tautan."
cd "$latest"
history=0
if [ -e series-history.v1 ] || [ -L series-history.v1 ]; then history=1; fi
for file in clinic.dump backup-started-at.utc SHA256SUMS series-history.v1; do
  if [ "$file" = series-history.v1 ] && [ "$history" = 0 ]; then continue; fi
  [ -f "$file" ] && [ ! -L "$file" ] && [ -s "$file" ] ||
    fail "Cadangan $latest belum lengkap atau bukan berkas biasa."
done

# Legacy backups have no series summary. For new backups neither the file
# nor its checksum can be dropped independently.
entries=$(awk -v history="$history" '
  {
    if (length($1) != 64 || $1 ~ /[^a-fA-F0-9]/ || substr($0,65) !~ /^ [ *](clinic\.dump|backup-started-at\.utc|series-history\.v1)$/) exit 1
    name = $2; sub(/^\*/, "", name)
    seen[name]++; print tolower($1) " *" name
  }
  END { if (seen["clinic.dump"] != 1 || seen["backup-started-at.utc"] != 1 || seen["series-history.v1"] + 0 != history) exit 1 }
' SHA256SUMS) || fail "Entri manifest $latest tidak valid atau tidak lengkap."
printf '%s\n' "$entries" | sha256sum -c - >/dev/null ||
  fail "Checksum cadangan $latest gagal."

if [ "$history" = 1 ]; then
  bytes=$(wc -c < series-history.v1)
  [ "$bytes" -le 85 ] && awk -v bytes="$bytes" '
    NR != 1 || length($0) + 1 != bytes || $0 !~ /^(0|[1-9][0-9]*) [0-9a-f]+$/ || length($2) != 64 { exit 1 }
  ' series-history.v1 || fail "Format ringkasan riwayat seri $latest tidak valid."
fi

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
