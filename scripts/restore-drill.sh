#!/bin/sh
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -ge 1 ] && [ "$#" -le 3 ] ||
  fail 'Penggunaan: sh scripts/restore-drill.sh DIREKTORI-CADANGAN [JUMLAH-RESERVASI [BRUTO-IDR]]'
backup=$1
shift
for expected in "$@"; do
  case "$expected" in ''|*[!0-9]*|0[0-9]*) fail 'Nilai pembanding harus bilangan bulat nonnegatif tanpa nol di depan.' ;; esac
done
case "$backup" in -*) backup=./$backup ;; esac
CDPATH= cd -P "$backup" || exit 1
[ -f clinic.dump ] && [ -f SHA256SUMS ] || fail 'Cadangan memerlukan clinic.dump dan SHA256SUMS.'

# Bind the checksum to the archive being restored, even if the manifest contains other entries.
checksum() {
  awk -v name="$1" '
    NF == 2 && ($2 == name || $2 == "*" name) { n++; hash = tolower($1) }
    END { if (n != 1 || length(hash) != 64 || hash ~ /[^a-f0-9]/) exit 1; print hash }
  ' SHA256SUMS
}
digest=$(checksum clinic.dump) || fail 'Checksum untuk clinic.dump tidak valid atau tidak ditemukan.'
if [ -e backup-started-at.utc ] || grep -q 'backup-started-at\.utc$' SHA256SUMS; then
  metadata_digest=$(checksum backup-started-at.utc) || fail 'Checksum waktu cadangan tidak ditemukan.'
  printf '%s  backup-started-at.utc\n' "$metadata_digest" | sha256sum -c - >/dev/null ||
    fail 'Metadata waktu cadangan gagal diverifikasi.'
  started=$(cat backup-started-at.utc)
  [ "${#started}" -eq 20 ] || fail 'Format waktu cadangan tidak valid.'
  printf '%s\n' "$started" | grep -Exq '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z' ||
    fail 'Format waktu cadangan tidak valid.'
  printf 'Pencadangan dimulai (UTC): %s\n' "$started"
else
  printf 'Waktu modifikasi clinic.dump (metadata berkas): %s\n' "$(stat -c %y clinic.dump)"
fi

# The Docker-generated ID belongs only to this invocation. The image creates a fresh
# anonymous database volume. Keep the app, host ports and production network out of the drill.
container=$(docker create --network none --env POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine)
trap 'docker rm --force --volumes "$container" >/dev/null' EXIT
trap 'exit 1' HUP INT TERM
docker start "$container" >/dev/null
attempt=0
until docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 90 ] || fail 'PostgreSQL sementara belum siap setelah 90 detik.'
  sleep 1
done
docker exec -i "$container" sh -ec 'umask 077; cat > /tmp/clinic.dump' < clinic.dump
printf '%s  /tmp/clinic.dump\n' "$digest" | docker exec -i "$container" sha256sum -c - >/dev/null ||
  fail 'Checksum clinic.dump tidak cocok. Pemulihan dihentikan.'
docker exec "$container" pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  -U postgres -d postgres /tmp/clinic.dump

query() { docker exec "$container" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres -c "$1"; }
bookings=$(query 'SELECT count(*) FROM public.bookings')
printf 'Jumlah reservasi: %s\n' "$bookings"
ledger=$(query "SELECT to_regclass('public.payment_receipts') IS NOT NULL")
if [ "$ledger" = t ]; then
  gross=$(query 'SELECT COALESCE(sum(amount), 0) FROM public.payment_receipts WHERE received_at IS NOT NULL')
  printf 'Penerimaan bruto bertanggal (IDR): %s\n' "$gross"
  undated=$(query 'SELECT count(*) FROM public.payment_receipts WHERE received_at IS NULL')
  printf 'Penerimaan historis tanpa tanggal (entri): %s\n' "$undated"
else
  gross=''
  printf '%s\n' 'Penerimaan bruto tidak tersedia. Arsip ini belum memiliki tabel penerimaan.'
fi

if [ "$#" -ge 1 ] && [ "$bookings" != "$1" ]; then fail "Jumlah reservasi berbeda dari pembanding $1."; fi
if [ "$#" -eq 2 ] && [ "$gross" != "$2" ]; then fail "Penerimaan bruto berbeda dari pembanding $2 IDR."; fi
printf '%s\n' 'Latihan pemulihan berhasil.'
