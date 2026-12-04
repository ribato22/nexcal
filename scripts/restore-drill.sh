#!/bin/sh
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  fail 'Penggunaan: sh scripts/restore-drill.sh DIREKTORI-CADANGAN [JUMLAH-RESERVASI [BRUTO-IDR]]
  [--paid-bookings N] [--receipts N] [--refunds N] [--refund-total IDR]
  [--closings N] [--reviews N] [--closing-variance IDR]'
}
nonnegative() {
  case "$1" in ''|*[!0-9]*|0[0-9]*) fail "Pembanding $2 harus bilangan bulat nonnegatif tanpa nol di depan." ;; esac
}
[ "$#" -ge 1 ] && [ -n "$1" ] || usage
backup=$1
shift
expected_bookings='' expected_gross='' expected_paid='' expected_receipts='' expected_refunds=''
expected_refund_total='' expected_closings='' expected_reviews='' expected_variance=''
while [ "$#" -gt 0 ]; do
  case "$1" in --*) break ;; esac
  if [ -z "$expected_bookings" ]; then
    nonnegative "$1" JUMLAH-RESERVASI
    expected_bookings=$1
  elif [ -z "$expected_gross" ]; then
    nonnegative "$1" BRUTO-IDR
    expected_gross=$1
  else
    usage
  fi
  shift
done
seen=' '
while [ "$#" -gt 0 ]; do
  option=$1
  [ "$#" -ge 2 ] || usage
  value=$2
  case "$seen" in *" $option "*) fail "Pembanding $option diberikan lebih dari sekali." ;; esac
  case "$option" in
    --paid-bookings|--receipts|--refunds|--refund-total|--closings|--reviews) nonnegative "$value" "$option" ;;
    --closing-variance)
      case "$value" in
        +*) value=${value#+}; nonnegative "$value" "$option" ;;
        -*) nonnegative "${value#-}" "$option"; [ "$value" != -0 ] || value=0 ;;
        *) nonnegative "$value" "$option" ;;
      esac ;;
    *) usage ;;
  esac
  case "$option" in
    --paid-bookings) expected_paid=$value ;;
    --receipts) expected_receipts=$value ;;
    --refunds) expected_refunds=$value ;;
    --refund-total) expected_refund_total=$value ;;
    --closings) expected_closings=$value ;;
    --reviews) expected_reviews=$value ;;
    --closing-variance) expected_variance=$value ;;
  esac
  seen="$seen$option "
  shift 2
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

# Older archives predate several ledger tables. An absent figure is distinct from
# a measured zero. Keep all queries in one psql invocation and scan each table once.
summary=$(docker exec -i "$container" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'bookings' AND column_name = 'payment_status') AS has_status,
       to_regclass('public.payment_receipts') IS NOT NULL AS has_receipts,
       to_regclass('public.payment_refunds') IS NOT NULL AS has_refunds,
       to_regclass('public.daily_cash_closings') IS NOT NULL AS has_closings,
       to_regclass('public.daily_cash_closing_reviews') IS NOT NULL AS has_reviews
\gset
\if :has_status
  SELECT count(*), count(*) FILTER (WHERE payment_status = 'PAID') FROM public.bookings;
\else
  SELECT count(*), '-' FROM public.bookings;
\endif
\if :has_receipts
  SELECT count(*), coalesce(sum(amount) FILTER (WHERE received_at IS NOT NULL), 0),
         count(*) FILTER (WHERE received_at IS NULL) FROM public.payment_receipts;
\else
  \echo -|-|-
\endif
\if :has_refunds
  SELECT count(*), coalesce(sum(amount), 0) FROM public.payment_refunds;
\else
  \echo -|-
\endif
\if :has_closings
  SELECT count(*), coalesce(sum(counted::numeric - opening - cash_in + cash_out), 0)
    FROM public.daily_cash_closings;
\else
  \echo -|-
\endif
\if :has_reviews
  SELECT count(*) FROM public.daily_cash_closing_reviews;
\else
  \echo -
\endif
SQL
)
{
  IFS='|' read -r bookings paid
  IFS='|' read -r receipts gross undated
  IFS='|' read -r refunds refund_total
  IFS='|' read -r closings variance
  read -r reviews
} <<EOF
$summary
EOF

mismatch=0
metric() {
  label=$1 actual=$2 expected=$3
  if [ "$actual" = '-' ]; then actual='tidak tersedia'; fi
  printf '%s: %s\n' "$label" "$actual"
  if [ -n "$expected" ] && [ "$actual" != "$expected" ]; then
    printf '%s berbeda dari pembanding %s; hasil pemulihan: %s.\n' "$label" "$expected" "$actual" >&2
    mismatch=1
  fi
}
metric 'Jumlah reservasi' "$bookings" "$expected_bookings"
metric 'Reservasi lunas' "$paid" "$expected_paid"
metric 'Jumlah kuitansi' "$receipts" "$expected_receipts"
metric 'Penerimaan bruto bertanggal (IDR)' "$gross" "$expected_gross"
metric 'Penerimaan historis tanpa tanggal (entri)' "$undated" ''
metric 'Jumlah pengembalian' "$refunds" "$expected_refunds"
metric 'Total pengembalian (IDR)' "$refund_total" "$expected_refund_total"
metric 'Jumlah tutup kas' "$closings" "$expected_closings"
metric 'Total selisih asli tutup kas (IDR)' "$variance" "$expected_variance"
metric 'Jumlah catatan pemeriksaan' "$reviews" "$expected_reviews"
[ "$mismatch" -eq 0 ] || exit 1
printf '%s\n' 'Latihan pemulihan berhasil.'
