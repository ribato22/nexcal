#!/bin/sh
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  fail 'Penggunaan: sh scripts/restore-drill.sh DIREKTORI-CADANGAN [JUMLAH-RESERVASI [BRUTO-IDR]]
  [--paid-bookings N] [--receipts N] [--refunds N] [--refund-total IDR]
  [--net IDR] [--overpayment-reviews N] [--closed-overpayments N]
  [--expired-payment-reviews N] [--closed-expired-payments N]
  [--waitlist-entries N] [--waitlist-events N] [--series-visits N] [--require-series-history]
  [--require-operations-history] [--require-midtrans-history] [--closings N] [--reviews N] [--closing-variance IDR]'
}
nonnegative() {
  case "$1" in ''|*[!0-9]*|0[0-9]*) fail "Pembanding $2 harus bilangan bulat nonnegatif tanpa nol di depan." ;; esac
}
[ "$#" -ge 1 ] && [ -n "$1" ] || usage
backup=$1
shift
expected_bookings='' expected_gross='' expected_paid='' expected_receipts='' expected_refunds=''
expected_refund_total='' expected_closings='' expected_reviews='' expected_variance=''
expected_net='' expected_overpayment_reviews='' expected_closed_overpayments=''
expected_expired_reviews='' expected_closed_expired=''
expected_waitlist='' expected_events='' expected_series=''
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
require_history=0
require_operations=0
require_midtrans=0
seen=' '
while [ "$#" -gt 0 ]; do
  option=$1
  case "$seen" in *" $option "*) fail "Pembanding $option diberikan lebih dari sekali." ;; esac
  seen="$seen$option "
  case "$option" in
    --require-series-history) require_history=1; shift; continue ;;
    --require-operations-history) require_operations=1; shift; continue ;;
    --require-midtrans-history) require_midtrans=1; shift; continue ;;
  esac
  [ "$#" -ge 2 ] || usage
  value=$2
  case "$option" in
    --paid-bookings|--receipts|--refunds|--refund-total|--closings|--reviews) nonnegative "$value" "$option" ;;
    --overpayment-reviews|--closed-overpayments) nonnegative "$value" "$option" ;;
    --expired-payment-reviews|--closed-expired-payments) nonnegative "$value" "$option" ;;
    --waitlist-entries|--waitlist-events|--series-visits) nonnegative "$value" "$option" ;;
    --closing-variance|--net)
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
    --net) expected_net=$value ;;
    --overpayment-reviews) expected_overpayment_reviews=$value ;;
    --closed-overpayments) expected_closed_overpayments=$value ;;
    --expired-payment-reviews) expected_expired_reviews=$value ;;
    --closed-expired-payments) expected_closed_expired=$value ;;
    --waitlist-entries) expected_waitlist=$value ;;
    --waitlist-events) expected_events=$value ;;
    --series-visits) expected_series=$value ;;
    --closings) expected_closings=$value ;;
    --reviews) expected_reviews=$value ;;
    --closing-variance) expected_variance=$value ;;
  esac
  shift 2
done
case "$backup" in -*) backup=./$backup ;; esac
history_sql=$(cat "$(dirname "$0")/series-history.sql")
operations_sql=$(cat "$(dirname "$0")/operations-history.sql")
midtrans_sql=$(cat "$(dirname "$0")/midtrans-history.sql")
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
read_history() {
  file=$1 title=$2 required=$3
  if [ -e "$file" ] || [ -L "$file" ] || grep -Fq "$file" SHA256SUMS; then
    [ -f "$file" ] && [ ! -L "$file" ] || fail "Berkas pembanding $title tidak tersedia."
    history_digest=$(checksum "$file") || fail "Checksum $title tidak valid."
    bytes=$(wc -c < "$file")
    value=$(head -c 86 "$file")
    [ "$bytes" -eq "$((${#value} + 1))" ] && [ "$bytes" -le 85 ] &&
      printf '%s\n' "$value" | LC_ALL=C awk '
        NR != 1 || $0 !~ /^(0|[1-9][0-9]*) [0-9a-f]+$/ || length($1) > 19 || length($2) != 64 { exit 1 }
      ' || fail "Format pembanding $title tidak valid."
    # Hash the value used for comparison, without reopening the file.
    actual_digest=$(printf '%s\n' "$value" | sha256sum)
    [ "${actual_digest%% *}" = "$history_digest" ] || fail "Checksum $title tidak cocok."
    printf '%s' "$value"
  elif [ "$required" = 1 ]; then
    fail "Cadangan tidak memiliki pembanding $title."
  fi
}
proof=$(read_history series-history.v1 'riwayat perubahan seri' "$require_history")
midtrans_proof=$(read_history midtrans-history.v1 'riwayat Midtrans' "$require_midtrans")
operations_proof=''
if [ -e operations-history.v1 ] || [ -L operations-history.v1 ] || grep -q 'operations-history\.v1' SHA256SUMS; then
  [ -f operations-history.v1 ] && [ ! -L operations-history.v1 ] || fail 'Berkas pembanding riwayat DP dan WhatsApp tidak tersedia.'
  operations_digest=$(checksum operations-history.v1) || fail 'Checksum riwayat DP dan WhatsApp tidak valid.'
  bytes=$(wc -c < operations-history.v1)
  operations_proof=$(head -c 171 operations-history.v1)
  [ "$bytes" -eq "$((${#operations_proof} + 1))" ] && [ "$bytes" -le 170 ] &&
    printf '%s\n' "$operations_proof" | LC_ALL=C awk '
      NR != 1 || $0 !~ /^(0|[1-9][0-9]*) [0-9a-f]+ (0|[1-9][0-9]*) [0-9a-f]+$/ ||
        length($1) > 19 || length($2) != 64 || length($3) > 19 || length($4) != 64 { exit 1 }
    ' ||
    fail 'Format pembanding riwayat DP dan WhatsApp tidak valid.'
  actual_digest=$(printf '%s\n' "$operations_proof" | sha256sum)
  [ "${actual_digest%% *}" = "$operations_digest" ] || fail 'Checksum riwayat DP dan WhatsApp tidak cocok.'
elif [ "$require_operations" = 1 ]; then
  fail 'Cadangan tidak memiliki pembanding riwayat DP dan WhatsApp.'
fi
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

history=$(docker exec -i "$container" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
$history_sql
\echo :history
SQL
)
[ "$history" != missing ] || fail 'Tabel riwayat perubahan seri hilang setelah migrasi.'
[ -n "$history" ] || fail 'Riwayat perubahan seri tidak dapat diperiksa.'
if [ -n "$proof" ]; then
  [ "$history" = "$proof" ] || fail 'Riwayat perubahan seri berbeda dari cadangan asal. Periksa jumlah dan isi catatan.'
  printf 'Riwayat perubahan seri: %s (isi terverifikasi)\n' "${history%% *}"
elif [ "$history" = - ]; then
  printf 'Riwayat perubahan seri: tidak tersedia\n'
else
  printf 'Riwayat perubahan seri: %s (tanpa pembanding)\n' "${history%% *}"
fi

operations=$(docker exec -i "$container" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
$operations_sql
\echo :operations
SQL
)
case "$operations" in
  missing) fail 'Tabel riwayat pemeriksaan DP hilang setelah migrasi.' ;;
  missing-expired) fail 'Tabel penutupan pembayaran terlambat hilang setelah migrasi.' ;;
  missing-whatsapp) fail 'Tabel riwayat serah terima WhatsApp hilang setelah migrasi.' ;;
  '') fail 'Riwayat DP dan WhatsApp tidak dapat diperiksa.' ;;
esac
if [ "$operations" = - ]; then
  [ -z "$operations_proof" ] || fail 'Tabel riwayat pemeriksaan DP dan serah terima WhatsApp tidak tersedia.'
  printf 'Permintaan cek DP: tidak tersedia\nSerah terima WhatsApp: tidak tersedia\n'
else
  read -r requests dp_hash handovers wa_hash <<EOF
$operations
EOF
  verification='tanpa pembanding'
  if [ -n "$operations_proof" ]; then
    read -r expected_requests expected_dp_hash expected_handovers expected_wa_hash <<EOF
$operations_proof
EOF
    [ "$requests $dp_hash" = "$expected_requests $expected_dp_hash" ] ||
      fail 'Riwayat pemeriksaan DP berbeda dari cadangan asal. Periksa permintaan dan keputusan pemilik.'
    [ "$handovers $wa_hash" = "$expected_handovers $expected_wa_hash" ] ||
      fail 'Riwayat serah terima WhatsApp berbeda dari cadangan asal. Periksa petugas dan hasil tindak lanjut.'
    verification='isi terverifikasi'
  fi
  printf 'Permintaan cek DP: %s (%s)\n' "$requests" "$verification"
  printf 'Serah terima WhatsApp: %s (%s)\n' "$handovers" "$verification"
fi

midtrans=$(docker exec -i "$container" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
$midtrans_sql
\echo :midtrans
SQL
)
case "$midtrans" in
  missing) fail 'Tabel riwayat Midtrans hilang setelah migrasi.' ;;
  '') fail 'Riwayat Midtrans tidak dapat diperiksa.' ;;
esac
if [ -n "$midtrans_proof" ]; then
  [ "$midtrans" = "$midtrans_proof" ] || fail 'Riwayat Midtrans berbeda dari cadangan asal. Periksa hasil dan jadwal pemeriksaan.'
  printf 'Pemeriksaan Midtrans: %s (isi terverifikasi)\n' "${midtrans%% *}"
elif [ "$midtrans" = - ]; then
  printf 'Pemeriksaan Midtrans: tidak tersedia\n'
else
  printf 'Pemeriksaan Midtrans: %s (tanpa pembanding)\n' "${midtrans%% *}"
fi

# Older archives predate several ledger tables. An absent figure is distinct from
# a measured zero. Only aggregate results leave the isolated database.
summary=$(docker exec -i "$container" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'bookings' AND column_name = 'payment_status') AS has_status,
       to_regclass('public.payment_receipts') IS NOT NULL AS has_receipts,
       to_regclass('public.payment_refunds') IS NOT NULL AS has_refunds,
       to_regclass('public.overpayment_reviews') IS NOT NULL AS has_overpayments,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'bookings' AND column_name = 'midtrans_review_reason') AS has_reason,
       to_regclass('public.expired_deposit_reviews') IS NOT NULL AS has_expired_reviews,
       to_regclass('public.cashier_cancellation_reviews') IS NOT NULL AS has_cashier_reviews,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'bookings' AND column_name = 'payment_expired_at') AS has_expiry,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'bookings' AND column_name = 'patient_cancelled_at') AS has_patient_cancellation,
       to_regclass('public.daily_cash_closings') IS NOT NULL AS has_closings,
       to_regclass('public.daily_cash_closing_reviews') IS NOT NULL AS has_reviews,
       to_regclass('public.waitlist_entries') IS NOT NULL AS has_waitlist,
       to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations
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
-- Older archives have neither marker. A partial schema or a missing column
-- after a completed migration cannot be treated as a legacy backup.
SELECT count(*) = 4 AS has_clinic_cancellation, count(*) BETWEEN 1 AND 3 AS missing_cancellation
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bookings'
    AND column_name IN ('clinic_cancelled_at', 'clinic_cancelled_by_id',
                        'clinic_cancelled_by_name', 'clinic_cancelled_by_role')
\gset
\if :has_migrations
  SELECT :'missing_cancellation'::boolean OR EXISTS (
    SELECT 1 FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL AND (
      (migration_name = '20261221090000_patient_cancellation_review' AND NOT :'has_patient_cancellation'::boolean)
      OR (migration_name = '20261221130000_clinic_cancellation_review' AND NOT :'has_clinic_cancellation'::boolean)
      OR (migration_name = '20261223100000_cancelled_cashier_midtrans' AND NOT :'has_cashier_reviews'::boolean)
    )
  ) AS missing_cancellation
  \gset
\endif
\if :missing_cancellation
  \echo -|-|0
\elif :has_overpayments
  -- Aggregate refunds first so split transfers never multiply the receipt amount.
  WITH per_receipt AS (
    SELECT r.booking_id, r.source, r.amount, r.received_at, r.cashier_method, coalesce(sum(f.amount), 0) AS refunded
      FROM public.payment_receipts r LEFT JOIN public.payment_refunds f ON f.receipt_id = r.id
     GROUP BY r.id
  ), ledger AS (
    SELECT booking_id, count(*) AS receipts, sum(refunded) AS refunded,
           sum(amount) FILTER (WHERE received_at IS NOT NULL) AS dated_gross,
           bool_and(refunded BETWEEN 0 AND amount) AS within_balance,
           bool_or(cashier_method IN ('CASH', 'BANK_TRANSFER')) FILTER (WHERE source = 'MANUAL') AS known_method,
           max(amount) FILTER (WHERE source = 'MANUAL') AS cashier,
           max(amount) FILTER (WHERE source = 'MIDTRANS') AS deposit
      FROM per_receipt GROUP BY booking_id
  ), cases AS (
    SELECT v.booking_id IS NOT NULL AS recorded,
           b.payment_status = 'PAID' AND b.midtrans_review_reason IS NULL AS closed,
           b.payment_status = 'REVIEW' AND b.midtrans_review_reason = 'GATEWAY' AS disputed,
\if :has_cashier_reviews
           -- An earlier overpayment decision survives cancellation. The final
           -- refund review, when present, is checked below on both receipts.
           b.status = 'CANCELLED' AND b.payment_expired_at IS NULL AND l.known_method
             AND b.dp_amount > 0 AND b.dp_amount < b.total_price
             AND v.reviewed_at <= coalesce(b.patient_cancelled_at, b.clinic_cancelled_at)
             AND ((b.payment_status = 'REFUNDED' AND b.midtrans_review_reason IS NULL)
               OR (b.payment_status = 'REVIEW' AND (
                 (b.patient_cancelled_at IS NOT NULL AND b.midtrans_review_reason = 'PATIENT_CANCELLED') OR
                 (b.clinic_cancelled_at IS NOT NULL AND b.midtrans_review_reason = 'CLINIC_CANCELLED')
               ))) AS cancelled,
\else
           false AS cancelled,
\endif
           b.payment_gateway = 'MIDTRANS' AND NOT b.legacy_payment_review
             AND b.total_price > 0 AND b.dp_amount BETWEEN 0 AND b.total_price
             AND l.cashier = b.total_price AND l.deposit = coalesce(nullif(b.dp_amount, 0), b.total_price) AS paid_twice,
           l.receipts = 2 AND l.within_balance AND l.dated_gross = v.gross
             AND v.refunded = l.deposit AND v.gross - v.refunded = b.total_price
             -- Later refunds can reduce current net without changing the owner's snapshot.
             AND l.refunded >= v.refunded AND v.reviewed_at IS NOT NULL
             AND btrim(v.reviewed_by_name) <> '' AND btrim(v.note) <> '' AS matches_review,
           b.payment_status = 'PAID' AS paid
      FROM public.bookings b
      LEFT JOIN ledger l ON l.booking_id = b.id
      LEFT JOIN public.overpayment_reviews v ON v.booking_id = b.id
  )
  SELECT count(*) FILTER (WHERE recorded), count(*) FILTER (WHERE recorded AND closed),
         count(*) FILTER (WHERE (recorded AND (closed OR disputed OR cancelled) AND paid_twice AND matches_review) IS NOT TRUE)
    FROM cases
   WHERE recorded OR (paid AND paid_twice);
\elif :has_reason
  -- The reason column and the review table were introduced in the same migration.
  \echo -|-|1
\else
  \echo -|-|0
\endif
\if :has_patient_cancellation
  \set cancelled_at 'b.patient_cancelled_at'
\else
  \set cancelled_at 'NULL::timestamptz'
\endif
\if :has_clinic_cancellation
  \set clinic_evidence 'b.clinic_cancelled_at, b.clinic_cancelled_by_id, b.clinic_cancelled_by_name, b.clinic_cancelled_by_role'
\else
  \set clinic_evidence 'NULL::timestamptz, NULL::text, NULL::text, NULL::text'
\endif
\if :missing_cancellation
  \echo -|-|-|-|-|-|1
\elif :has_expired_reviews
  -- Refunds must balance on each original receipt, even for split transfers.
  -- The clinic marker takes precedence over any free-text cancellation reason.
  WITH cases AS (
    SELECT v.booking_id IS NOT NULL OR q.booking_id IS NOT NULL AS recorded,
           :cancelled_at IS NOT NULL AS patient_cancelled,
           c.cancelled_at IS NOT NULL AS clinic_cancelled,
           b.payment_status = 'REFUNDED' AND b.midtrans_review_reason IS NULL AS closed,
           b.payment_gateway = 'MIDTRANS' AND b.payment_status = 'REVIEW' AND b.midtrans_review_reason = 'GATEWAY' AS disputed,
           q.booking_id IS NOT NULL AND v.booking_id IS NULL AND l.receipts = 2
             AND b.payment_status = 'REVIEW' AND (
               (:cancelled_at IS NOT NULL AND b.midtrans_review_reason::text = 'PATIENT_CANCELLED') OR
               (c.cancelled_at IS NOT NULL AND b.midtrans_review_reason::text = 'CLINIC_CANCELLED')
             ) AS late_deposit,
           b.status = 'CANCELLED' AND NOT b.legacy_payment_review
             AND CASE WHEN c.cancelled_at IS NOT NULL THEN
                   :cancelled_at IS NULL AND b.payment_expired_at IS NULL AND c.cancelled_at <= coalesce(q.reviewed_at, v.reviewed_at)
                   AND btrim(c.actor_id) <> '' AND btrim(c.actor_name) <> '' AND c.actor_role IN ('STAFF', 'OWNER')
                 WHEN c.actor_id IS NOT NULL OR c.actor_name IS NOT NULL OR c.actor_role IS NOT NULL THEN false
                 WHEN :cancelled_at IS NOT NULL THEN
                   b.payment_expired_at IS NULL AND :cancelled_at <= coalesce(q.reviewed_at, v.reviewed_at)
                   AND b.cancel_reason = 'Dibatalkan oleh pasien melalui portal'
                 ELSE
                   -- A legacy expiry verified by the owner can predate payment_expired_at.
                   b.payment_expired_at IS NOT NULL OR
                   (b.payment_due_at <= v.reviewed_at AND b.cancel_reason = 'Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.')
                 END
             AND b.dp_amount BETWEEN 0 AND b.total_price
             AND l.valid_receipts
             -- The cashier-only decision predates the late DP. It remains
             -- evidence for the cashier receipt, never for the DP refund.
             AND (q.booking_id IS NULL OR (
               b.payment_gateway = 'MIDTRANS' AND (:cancelled_at IS NOT NULL OR c.cancelled_at IS NOT NULL)
               AND b.dp_amount > 0 AND b.dp_amount < b.total_price
               AND q.amount = b.total_price AND q.reviewed_at IS NOT NULL
               AND btrim(q.reviewed_by_name) <> '' AND btrim(q.note) <> ''
               AND NOT EXISTS (SELECT 1 FROM public.overpayment_reviews o WHERE o.booking_id = b.id)
               AND l.full_cashier AND l.cashier_returned AND l.last_cashier_refund <= q.reviewed_at
               AND (l.receipts = 1 OR (l.receipts = 2 AND l.online))
               AND (v.booking_id IS NULL OR q.reviewed_at <= v.reviewed_at)
             ))
             AND CASE WHEN v.booking_id IS NULL THEN
                   q.booking_id IS NOT NULL AND (l.receipts = 1 OR b.payment_status = 'REVIEW')
                 ELSE
                   v.reviewed_at IS NOT NULL AND btrim(v.reviewed_by_name) <> '' AND btrim(v.note) <> ''
                   AND v.amount = l.gross AND l.fully_returned AND l.last_refund <= v.reviewed_at
                   AND CASE WHEN b.payment_gateway IS NULL THEN
                     (:cancelled_at IS NOT NULL OR c.cancelled_at IS NOT NULL)
                     AND b.payment_ref_id IS NULL AND b.payment_due_at IS NULL AND b.payment_expired_at IS NULL
                     AND b.total_price > 0 AND l.receipts = 1 AND l.full_cashier
                   ELSE
                     b.payment_gateway = 'MIDTRANS' AND l.online AND (l.receipts = 1 OR (
                       l.receipts = 2 AND (:cancelled_at IS NOT NULL OR c.cancelled_at IS NOT NULL)
                       AND b.dp_amount > 0 AND b.dp_amount < b.total_price
                       AND (l.cashier_balance OR (:'has_cashier_reviews'::boolean AND l.full_cashier))
                     ))
                   END
                 END AS matches_review
      FROM public.bookings b
      CROSS JOIN LATERAL (VALUES (:clinic_evidence)) AS c(cancelled_at, actor_id, actor_name, actor_role)
      LEFT JOIN public.expired_deposit_reviews v ON v.booking_id = b.id
\if :has_cashier_reviews
      LEFT JOIN public.cashier_cancellation_reviews q ON q.booking_id = b.id
\else
      LEFT JOIN public.expired_deposit_reviews q ON false
\endif
      CROSS JOIN LATERAL (
        SELECT count(*) AS receipts, sum(r.amount) AS gross,
               bool_and(r.received_at IS NOT NULL AND f.total BETWEEN 0 AND r.amount) AS valid_receipts,
               bool_and(f.total = r.amount) AS fully_returned,
               bool_and(f.total = r.amount) FILTER (WHERE r.source = 'MANUAL') AS cashier_returned,
               max(f.last_refund) AS last_refund,
               max(f.last_refund) FILTER (WHERE r.source = 'MANUAL') AS last_cashier_refund,
               count(*) FILTER (WHERE r.source = 'MANUAL' AND r.cashier_method IN ('CASH', 'BANK_TRANSFER')
                 AND r.amount = b.total_price) = 1 AS full_cashier,
               count(*) FILTER (WHERE r.source = 'MANUAL' AND r.amount = b.total_price - b.dp_amount) = 1 AS cashier_balance,
               count(*) FILTER (WHERE r.source = 'MIDTRANS'
                 AND r.amount = coalesce(nullif(b.dp_amount, 0), b.total_price)) = 1 AS online
          FROM public.payment_receipts r
          CROSS JOIN LATERAL (SELECT coalesce(sum(amount), 0) AS total, max(refunded_at) AS last_refund
                                FROM public.payment_refunds WHERE receipt_id = r.id) f
         WHERE r.booking_id = b.id
      ) l
     WHERE v.booking_id IS NOT NULL OR q.booking_id IS NOT NULL OR
           (b.payment_status = 'REFUNDED' AND (
             c.cancelled_at IS NOT NULL OR :cancelled_at IS NOT NULL OR
             (b.payment_gateway = 'MIDTRANS' AND (b.payment_expired_at IS NOT NULL OR
               (b.payment_due_at IS NOT NULL AND b.cancel_reason = 'Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.')))
           ))
  )
  SELECT count(*) FILTER (WHERE recorded AND NOT patient_cancelled AND NOT clinic_cancelled),
         count(*) FILTER (WHERE recorded AND closed AND NOT patient_cancelled AND NOT clinic_cancelled),
         CASE WHEN :'has_patient_cancellation'::boolean THEN count(*) FILTER (WHERE recorded AND patient_cancelled)::text ELSE '-' END,
         CASE WHEN :'has_patient_cancellation'::boolean THEN count(*) FILTER (WHERE recorded AND closed AND patient_cancelled)::text ELSE '-' END,
         CASE WHEN :'has_clinic_cancellation'::boolean THEN count(*) FILTER (WHERE recorded AND clinic_cancelled)::text ELSE '-' END,
         CASE WHEN :'has_clinic_cancellation'::boolean THEN count(*) FILTER (WHERE recorded AND closed AND clinic_cancelled)::text ELSE '-' END,
         count(*) FILTER (WHERE (recorded AND (closed OR disputed OR late_deposit) AND matches_review) IS NOT TRUE)
    FROM cases;
\elif :has_expiry
  -- The expiry marker and the review table ship together.
  \echo -|-|-|-|-|-|1
\else
  \echo -|-|-|-|-|-|0
\endif

-- Both features shipped in 2.22. A partial schema is not a legacy snapshot.
SELECT count(*) = 4 AS has_series, count(*) > 0 AS has_desk_columns
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bookings'
   AND column_name IN ('desk_created_by_id', 'desk_agreed_at', 'series_source_id', 'series_scheduled_for')
\gset
\set desk_migrated false
\if :has_migrations
  SELECT EXISTS (SELECT 1 FROM public._prisma_migrations
                  WHERE migration_name IN ('20261214170000_waitlist', '20261214173000_booking_series')
                    AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS desk_migrated
  \gset
\endif
SELECT :'has_waitlist'::boolean OR :'has_desk_columns'::boolean OR :'desk_migrated'::boolean AS expect_desk
\gset
\if :has_waitlist
  -- Past requests and inactive services are still legitimate queue history.
  SELECT count(*), count(*) FILTER (WHERE (
           p.organization_id = w.organization_id AND btrim(w.patient_name) <> ''
           AND w.patient_phone ~ '^[+][1-9][0-9]{7,14}$' AND w.start_time IS NOT NULL AND w.created_at IS NOT NULL
         ) IS NOT TRUE)
    FROM public.waitlist_entries w
    LEFT JOIN public.service_types s ON s.id = w.service_type_id
    LEFT JOIN public.users p ON p.id = s.user_id;
\elif :expect_desk
  \echo -|1
\else
  \echo -|0
\endif
-- A restored 2.22 queue legitimately lacks contact history. A partial 2.23 schema does not.
SELECT to_regclass('public.waitlist_events') IS NOT NULL AS has_events,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'waitlist_entries' AND column_name = 'last_event_id') AS has_pointer
\gset
\set contact_migrated false
\if :has_migrations
  SELECT EXISTS (SELECT 1 FROM public._prisma_migrations
                  WHERE migration_name = '20261214190000_waitlist_contact'
                    AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS contact_migrated
  \gset
\endif
SELECT :'has_events'::boolean AND :'has_pointer'::boolean AS can_check_events,
       :'has_events'::boolean OR :'has_pointer'::boolean OR :'contact_migrated'::boolean AS expect_events
\gset
\if :can_check_events
  -- Use recorded times, never the time of the drill. Expired assignments are valid history.
  WITH history AS (
    SELECT e.*, lag(kind) OVER sequence AS previous_kind, lag(actor_id) OVER sequence AS previous_actor,
           lag(expires_at) OVER sequence AS previous_expiry, lead(id) OVER sequence AS next_id
      FROM public.waitlist_events e
      WINDOW sequence AS (PARTITION BY entry_id ORDER BY created_at, id)
  )
  SELECT count(h.id), count(*) FILTER (WHERE (
    CASE WHEN h.id IS NULL THEN w.last_event_id IS NULL
    ELSE
      h.organization_id = u.organization_id AND btrim(h.service_name) <> ''
      AND (w.id IS NULL OR (h.organization_id = w.organization_id AND h.start_time = w.start_time))
      AND CASE WHEN h.kind IN ('CLAIMED','TAKEN_OVER','WAITING')
               THEN h.expires_at = h.created_at + interval '15 minutes'
               ELSE h.expires_at IS NULL END
      AND CASE
        WHEN h.kind = 'CLAIMED' THEN h.previous_kind IS NULL OR h.previous_kind = 'RELEASED'
        WHEN h.kind = 'TAKEN_OVER' THEN h.previous_expiry IS NOT NULL
        WHEN h.kind = 'REMOVED' THEN true
        ELSE h.previous_actor = h.actor_id AND h.previous_expiry > h.created_at
          AND (h.kind <> 'WAITING' OR h.previous_kind IN ('CLAIMED','TAKEN_OVER'))
      END
      AND CASE WHEN h.kind IN ('DECLINED','BOOKED','REMOVED') THEN w.id IS NULL AND h.next_id IS NULL
               WHEN h.next_id IS NULL THEN w.last_event_id = h.id
               ELSE w.last_event_id IS DISTINCT FROM h.id END
    END
  ) IS NOT TRUE)
    FROM history h FULL JOIN public.waitlist_entries w ON w.id = h.entry_id
    LEFT JOIN public.users u ON u.id = h.actor_id;
\elif :expect_events
  \echo -|1
\else
  \echo -|0
\endif
\if :has_series
  -- Desk visits made from the queue have consent but no series. A transfer can
  -- change the practitioner, service and date within the same clinic.
  SELECT count(b.series_source_id), count(*) FILTER (WHERE (
           b.desk_agreed_at IS NOT NULL AND actor.organization_id = provider.organization_id
           AND service.user_id = b.user_id AND b.start_time < b.end_time
           AND ((b.series_source_id IS NULL AND b.series_scheduled_for IS NULL)
             OR (b.series_source_id IS NOT NULL AND b.series_scheduled_for IS NOT NULL
                 AND original.id <> b.id AND origin_provider.organization_id = provider.organization_id
                 AND original.patient_name = b.patient_name AND original.patient_phone = b.patient_phone
                 AND (b.reschedule_count > 0 OR b.series_scheduled_for = b.date)))
         ) IS NOT TRUE)
    FROM public.bookings b
    LEFT JOIN public.users actor ON actor.id = b.desk_created_by_id
    LEFT JOIN public.users provider ON provider.id = b.user_id
    LEFT JOIN public.service_types service ON service.id = b.service_type_id
    LEFT JOIN public.bookings original ON original.id = b.series_source_id
    LEFT JOIN public.users origin_provider ON origin_provider.id = original.user_id
   WHERE b.series_source_id IS NOT NULL OR b.series_scheduled_for IS NOT NULL
      OR b.desk_created_by_id IS NOT NULL OR b.desk_agreed_at IS NOT NULL;
\elif :expect_desk
  \echo -|1
\else
  \echo -|0
\endif
SQL
)
{
  IFS='|' read -r bookings paid
  IFS='|' read -r receipts gross undated
  IFS='|' read -r refunds refund_total
  IFS='|' read -r closings variance
  read -r reviews
  IFS='|' read -r overpayment_reviews closed_overpayments invalid_overpayments
  IFS='|' read -r expired_reviews closed_expired patient_reviews closed_patient clinic_reviews closed_clinic invalid_cancelled
  IFS='|' read -r waitlist invalid_waitlist
  IFS='|' read -r events invalid_events
  IFS='|' read -r series invalid_series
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
net='-'
if [ "$gross" != '-' ] && [ "$refund_total" != '-' ]; then net=$((gross - refund_total)); fi
metric 'Penerimaan neto (IDR)' "$net" "$expected_net"
metric 'Riwayat penutupan kelebihan bayar' "$overpayment_reviews" "$expected_overpayment_reviews"
metric 'Kasus kelebihan bayar tetap ditutup' "$closed_overpayments" "$expected_closed_overpayments"
if [ "$invalid_overpayments" != 0 ]; then
  printf '%s\n' 'Riwayat penutupan kelebihan bayar tidak lengkap atau tidak cocok dengan pembayaran.' >&2
  mismatch=1
fi
metric 'Riwayat penutupan pembayaran terlambat' "$expired_reviews" "$expected_expired_reviews"
metric 'Kasus pembayaran terlambat tetap ditutup' "$closed_expired" "$expected_closed_expired"
metric 'Riwayat penutupan pembatalan pasien' "$patient_reviews" ''
metric 'Kasus pembatalan pasien tetap ditutup' "$closed_patient" ''
metric 'Riwayat penutupan pembatalan klinik' "$clinic_reviews" ''
metric 'Kasus pembatalan klinik tetap ditutup' "$closed_clinic" ''
if [ "$invalid_cancelled" != 0 ]; then
  printf '%s\n' 'Riwayat penutupan pembayaran terlambat, pembatalan pasien atau pembatalan klinik tidak lengkap atau tidak cocok dengan pengembalian.' >&2
  mismatch=1
fi
metric 'Entri daftar tunggu' "$waitlist" "$expected_waitlist"
metric 'Riwayat penanganan daftar tunggu' "$events" "$expected_events"
if [ "$invalid_events" != 0 ]; then
  printf '%s\n' 'Riwayat penanganan daftar tunggu, petugas atau batas waktunya tidak konsisten.' >&2
  mismatch=1
fi
metric 'Kunjungan berulang' "$series" "$expected_series"
if [ "$invalid_waitlist" != 0 ]; then
  printf '%s\n' 'Data daftar tunggu tidak lengkap atau tidak cocok dengan klinik layanan.' >&2
  mismatch=1
fi
if [ "$invalid_series" != 0 ]; then
  printf '%s\n' 'Data kunjungan berulang atau persetujuan pasien di meja resepsionis tidak konsisten.' >&2
  mismatch=1
fi
metric 'Jumlah tutup kas' "$closings" "$expected_closings"
metric 'Total selisih asli tutup kas (IDR)' "$variance" "$expected_variance"
metric 'Jumlah catatan pemeriksaan' "$reviews" "$expected_reviews"
[ "$mismatch" -eq 0 ] || exit 1
printf '%s\n' 'Latihan pemulihan berhasil.'
