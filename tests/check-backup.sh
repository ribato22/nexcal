#!/bin/sh
set -eu

script=$(CDPATH= cd -P "$(dirname "$0")/../scripts" && pwd)/check-backup.sh
work=$(mktemp -d)
cd "$work"
root='cadangan klinik'
mkdir "$root" "$root/.partial-nexcal-test"
cleanup() {
  for dir in "$root"/nexcal-*; do
    [ -d "$dir" ] || continue
    rm -f "$dir/clinic.dump" "$dir/backup-started-at.utc" "$dir/SHA256SUMS" \
      "$dir/series-history.v1" "$dir/operations-history.v1" "$dir/midtrans-history.v1"
    rmdir "$dir"
  done
  rmdir "$root/.partial-nexcal-test" "$root"
  rm -f output
  if [ -d status ]; then rm -f status/backup.json; rmdir status; fi
  cd /
  rmdir "$work"
}
trap cleanup 0

check() { sh "$script" "$@"; }
reject() {
  reason=$1
  shift
  if check "$@" >output 2>&1; then
    echo "Pemeriksaan seharusnya gagal: $*" >&2
    exit 1
  fi
  grep -Fq "$reason" output || { cat output >&2; exit 1; }
}
seal() { (cd "$1" && sha256sum clinic.dump backup-started-at.utc > SHA256SUMS); }
snapshot() {
  day=$(date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ)
  name=$(date -u -d "$day" +%Y%m%dT%H%M%SZ)
  dir="$root/nexcal-$name-abcdefgh"
  mkdir "$dir"
  printf '%s\n' "$day" > "$dir/backup-started-at.utc"
  printf '%s\n' 'synthetic archive' > "$dir/clinic.dump"
  seal "$dir"
  printf '%s\n' "$dir"
}

reject 'tidak ditemukan' 'lokasi kosong'
reject 'cadangan selesai' "$root"
old=$(snapshot '27 hours ago')
touch "$old/clinic.dump"
reject '26 jam' "$root"
check "$root" 28
reject 'bilangan bulat positif' "$root" 0

recent=$(snapshot '2 hours ago')
check "$root"
reject '1 jam' "$root" 1
printf 'changed\n' >> "$recent/clinic.dump"
reject 'Checksum' "$root"
seal "$recent"
check "$root"

# Fresh files or a recently copied archive cannot cover a missing/altered timestamp.
printf '2001-01-01T00:00:00Z\n' > "$recent/backup-started-at.utc"
reject 'Checksum' "$root"
(cd "$recent" && sha256sum clinic.dump > SHA256SUMS)
reject 'manifest' "$root"
printf '2001-02-31T00:00:00Z\n' > "$recent/backup-started-at.utc"
seal "$recent"
reject 'waktu UTC' "$root"
date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ > "$recent/backup-started-at.utc"
seal "$recent"
reject 'masa depan' "$root"

newest=$(snapshot 'now')
check "$root" | grep -Fq "${newest##*/}"

# Both the sidecar and its unique checksum are required once either is present.
history="$newest/series-history.v1"
hash=$(printf 'simulated history' | sha256sum | cut -c1-64)
seal_history() { (cd "$newest" && sha256sum clinic.dump backup-started-at.utc series-history.v1 > SHA256SUMS); }
report() { sh "$(dirname "$script")/report-backup-health.sh" "$root" status; }
printf '4 %s\n' "$hash" > "$history"
reject 'manifest' "$root"
seal_history
check "$root"
report
grep -q '"state":"ok"' status/backup.json
printf '3 %s\n' "$hash" > "$history"
reject 'Checksum' "$root"
if report; then exit 1; fi
grep -q '"state":"failed"' status/backup.json
if grep -qF "$hash" status/backup.json; then exit 1; fi
seal_history
(cd "$newest" && sha256sum series-history.v1 >> SHA256SUMS)
reject 'manifest' "$root"
for invalid in "-1 $hash\n" "0 $hash" "4  $hash\n" "4 $hash\n\n" "4 $hash.\n"; do
  printf '%b' "$invalid" > "$history"
  seal_history
  reject 'riwayat' "$root"
done
printf '0 %s\n' "$hash" > "$history"
seal_history
rm -f "$history"
reject 'manifest' "$root"
if [ "$(uname -s)" = Linux ]; then
  ln -s clinic.dump "$history"
  seal_history
  reject 'biasa' "$root"
  rm -f "$history"
fi
printf '0 %s\n' "$hash" > "$history"
seal_history
report
grep -q '"state":"ok"' status/backup.json

# The two count/digest pairs describe DP reviews and WhatsApp handoffs, respectively.
operations="$newest/operations-history.v1"
wa_hash=$(printf 'simulated handoffs' | sha256sum | cut -c1-64)
seal_all() {
  seal_history
  (cd "$newest" && sha256sum operations-history.v1 >> SHA256SUMS)
}
printf '0 %s 2 %s\n' "$hash" "$wa_hash" > "$operations"
reject 'manifest' "$root"
seal_all
check "$root"
printf '0 %s 1 %s\n' "$hash" "$wa_hash" > "$operations"
reject 'Checksum' "$root"
if report; then exit 1; fi
grep -q '"state":"failed"' status/backup.json
if grep -qF "$wa_hash" status/backup.json; then exit 1; fi
seal_all
(cd "$newest" && sha256sum operations-history.v1 >> SHA256SUMS)
reject 'manifest' "$root"
for invalid in "0 $hash\n" "01 $hash 1 $wa_hash\n" "1 $hash -1 $wa_hash\n" \
  "1 $hash 12345678901234567890 $wa_hash\n" "1 $hash  2 $wa_hash\n" \
  "1 $hash 2 $wa_hash" "1 $hash 2 $wa_hash\n\n" "1 $hash 2 $wa_hash\r\n" \
  "1 $hash 2 A$(printf '%s' "$wa_hash" | cut -c2-)\n" "1 $hash 2 abc\n"; do
  printf '%b' "$invalid" > "$operations"
  seal_all
  reject 'riwayat' "$root"
done
rm -f "$operations"
reject 'manifest' "$root"
if [ "$(uname -s)" = Linux ]; then
  ln -s clinic.dump "$operations"
  seal_all
  reject 'biasa' "$root"
  rm -f "$operations"
fi
printf '1234567890123456789 %s 1234567890123456789 %s\n' "$hash" "$wa_hash" > "$operations"
seal_all
report
grep -q '"state":"ok"' status/backup.json

# New backups include a separate proof for automatic Midtrans checks.
midtrans="$newest/midtrans-history.v1"
seal_midtrans() {
  seal_all
  (cd "$newest" && sha256sum midtrans-history.v1 >> SHA256SUMS)
}
printf '3 %s\n' "$hash" > "$midtrans"
reject 'manifest' "$root"
seal_midtrans
check "$root"
printf '2 %s\n' "$hash" > "$midtrans"
reject 'Checksum' "$root"
if report; then exit 1; fi
grep -q '"state":"failed"' status/backup.json
seal_midtrans
(cd "$newest" && sha256sum midtrans-history.v1 >> SHA256SUMS)
reject 'manifest' "$root"
for invalid in "01 $hash\n" "0 $hash" "1 $hash 2 $wa_hash\n" "1 A$(printf '%s' "$hash" | cut -c2-)\n"; do
  printf '%b' "$invalid" > "$midtrans"
  seal_midtrans
  reject 'Midtrans' "$root"
done
rm -f "$midtrans"
reject 'manifest' "$root"
if [ "$(uname -s)" = Linux ]; then
  ln -s clinic.dump "$midtrans"
  seal_midtrans
  reject 'biasa' "$root"
  rm -f "$midtrans"
fi
printf '0 %s\n' "$hash" > "$midtrans"
seal_midtrans
report
grep -q '"state":"ok"' status/backup.json
printf '%s\n' 'Usia, checksum, riwayat seri, tugas DP, serah terima WhatsApp, pemeriksaan Midtrans, salinan parsial, dan pemulihan status lulus.'
