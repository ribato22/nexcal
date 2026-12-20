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
operations=0
midtrans=0
if [ -e series-history.v1 ] || [ -L series-history.v1 ]; then history=1; fi
if [ -e operations-history.v1 ] || [ -L operations-history.v1 ]; then operations=1; fi
if [ -e midtrans-history.v1 ] || [ -L midtrans-history.v1 ]; then midtrans=1; fi
for file in clinic.dump backup-started-at.utc SHA256SUMS series-history.v1 operations-history.v1 midtrans-history.v1; do
  if [ "$file" = series-history.v1 ] && [ "$history" = 0 ]; then continue; fi
  if [ "$file" = operations-history.v1 ] && [ "$operations" = 0 ]; then continue; fi
  if [ "$file" = midtrans-history.v1 ] && [ "$midtrans" = 0 ]; then continue; fi
  [ -f "$file" ] && [ ! -L "$file" ] && [ -s "$file" ] ||
    fail "Cadangan $latest belum lengkap atau bukan berkas biasa."
done

# Older backups may omit summaries. Each file must have exactly one checksum.
entries=$(awk -v history="$history" -v operations="$operations" -v midtrans="$midtrans" '
  {
    if (length($1) != 64 || $1 ~ /[^a-fA-F0-9]/ || substr($0,65) !~ /^ [ *](clinic\.dump|backup-started-at\.utc|(series|operations|midtrans)-history\.v1)$/) exit 1
    name = $2; sub(/^\*/, "", name)
    seen[name]++; print tolower($1) " *" name
  }
  END {
    if (seen["clinic.dump"] != 1 || seen["backup-started-at.utc"] != 1 ||
        seen["series-history.v1"] + 0 != history || seen["operations-history.v1"] + 0 != operations ||
        seen["midtrans-history.v1"] + 0 != midtrans) exit 1
  }
' SHA256SUMS) || fail "Entri manifest $latest tidak valid atau tidak lengkap."
printf '%s\n' "$entries" | sha256sum -c - >/dev/null ||
  fail "Checksum cadangan $latest gagal."

# One LF-terminated line with one or two count/digest pairs separated by single spaces.
valid_summary() {
  bytes=$(wc -c < "$1") || return 1
  [ "$bytes" -le "$((85 * $2))" ] && awk -v bytes="$bytes" -v pairs="$2" '
    NR != 1 || length($0) + 1 != bytes || NF != 2 * pairs || $0 ~ /[^0-9a-f ]|^ |  | $/ { exit 1 }
    {
      for (i = 1; i <= NF; i += 2) {
        if ($i !~ /^(0|[1-9][0-9]*)$/ || length($i) > 19 || length($(i + 1)) != 64) exit 1
      }
    }
  ' "$1"
}
if [ "$history" = 1 ]; then
  valid_summary series-history.v1 1 || fail "Format ringkasan riwayat seri $latest tidak valid."
fi
if [ "$operations" = 1 ]; then
  valid_summary operations-history.v1 2 || fail "Format ringkasan riwayat tugas DP dan WhatsApp $latest tidak valid."
fi
if [ "$midtrans" = 1 ]; then
  valid_summary midtrans-history.v1 1 || fail "Format ringkasan riwayat pemeriksaan Midtrans $latest tidak valid."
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
