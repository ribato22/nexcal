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
    rm -f "$stage/clinic.dump" "$stage/backup-started-at.utc" "$stage/SHA256SUMS" \
      "$stage/series-history.v1" "$stage/operations-history.v1" "$stage/midtrans-history.v1" "$stage/messages"
    rmdir "$stage"
  fi
}
trap cleanup 0
trap 'exit 1' HUP INT TERM

history_sql=$(cat "$(dirname "$0")/series-history.sql")
operations_sql=$(cat "$(dirname "$0")/operations-history.sql")
midtrans_sql=$(cat "$(dirname "$0")/midtrans-history.sql")
date -u +%Y-%m-%dT%H:%M:%SZ > "$stage/backup-started-at.utc"
# Keep the read-only transaction open while pg_dump imports its snapshot. Only
# pg_dump writes to stdout. Emit the proofs on stderr only after a successful dump.
if ! docker compose "$@" exec -T db sh -ec '
  exec psql -XqAt -v ON_ERROR_STOP=1 --no-password -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' > "$stage/clinic.dump" 2> "$stage/messages" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot
\gset
$history_sql
$operations_sql
$midtrans_sql
\setenv NEXCAL_SNAPSHOT :snapshot
\setenv NEXCAL_HISTORY :history
\setenv NEXCAL_OPERATIONS :operations
\setenv NEXCAL_MIDTRANS :midtrans
\! pg_dump -Fc -w -U "\$POSTGRES_USER" -d "\$POSTGRES_DB" --snapshot="\$NEXCAL_SNAPSHOT" --exclude-table-data=public.whatsapp_delivery_guard && printf 'NEXCAL_HISTORY=%s\nNEXCAL_OPERATIONS=%s\nNEXCAL_MIDTRANS=%s\n' "\$NEXCAL_HISTORY" "\$NEXCAL_OPERATIONS" "\$NEXCAL_MIDTRANS" >&2
COMMIT;
SQL
then
  sed '/^NEXCAL_HISTORY=/d; /^NEXCAL_OPERATIONS=/d; /^NEXCAL_MIDTRANS=/d' "$stage/messages" >&2
  fail 'Pencadangan database gagal.'
fi
sed '/^NEXCAL_HISTORY=/d; /^NEXCAL_OPERATIONS=/d; /^NEXCAL_MIDTRANS=/d' "$stage/messages" >&2
history=$(sed -n 's/^NEXCAL_HISTORY=//p' "$stage/messages")
operations=$(sed -n 's/^NEXCAL_OPERATIONS=//p' "$stage/messages")
midtrans=$(sed -n 's/^NEXCAL_MIDTRANS=//p' "$stage/messages")
rm -f "$stage/messages"
case "$history" in
  -) ;;
  missing) fail 'Tabel riwayat perubahan seri tidak ditemukan setelah migrasi.' ;;
  *) printf '%s\n' "$history" > "$stage/series-history.v1"
     [ "$(wc -l < "$stage/series-history.v1")" -eq 1 ] &&
       grep -Exq '(0|[1-9][0-9]{0,18}) [0-9a-f]{64}' "$stage/series-history.v1" ||
       fail 'Pencadangan atau pemeriksaan riwayat perubahan seri gagal.' ;;
esac
case "$operations" in
  -) ;;
  missing) fail 'Tabel riwayat pemeriksaan DP tidak ditemukan setelah migrasi.' ;;
  missing-expired) fail 'Tabel penutupan pembayaran terlambat tidak ditemukan setelah migrasi.' ;;
  missing-whatsapp) fail 'Tabel riwayat serah terima WhatsApp tidak ditemukan setelah migrasi.' ;;
  *) printf '%s\n' "$operations" > "$stage/operations-history.v1"
     [ "$(wc -l < "$stage/operations-history.v1")" -eq 1 ] &&
       LC_ALL=C grep -Exq '(0|[1-9][0-9]{0,18}) [0-9a-f]{64} (0|[1-9][0-9]{0,18}) [0-9a-f]{64}' "$stage/operations-history.v1" ||
       fail 'Pencadangan atau pemeriksaan riwayat DP dan WhatsApp gagal.' ;;
esac
case "$midtrans" in
  -) ;;
  missing) fail 'Tabel riwayat Midtrans tidak ditemukan setelah migrasi.' ;;
  *) printf '%s\n' "$midtrans" > "$stage/midtrans-history.v1"
     [ "$(wc -l < "$stage/midtrans-history.v1")" -eq 1 ] &&
       LC_ALL=C grep -Exq '(0|[1-9][0-9]{0,18}) [0-9a-f]{64}' "$stage/midtrans-history.v1" ||
       fail 'Pencadangan atau pemeriksaan riwayat Midtrans gagal.' ;;
esac
docker compose "$@" exec -T db pg_restore --list < "$stage/clinic.dump" > /dev/null
(
  cd "$stage"
  set -- clinic.dump backup-started-at.utc
  if [ -f series-history.v1 ]; then set -- "$@" series-history.v1; fi
  if [ -f operations-history.v1 ]; then set -- "$@" operations-history.v1; fi
  if [ -f midtrans-history.v1 ]; then set -- "$@" midtrans-history.v1; fi
  sha256sum "$@" > SHA256SUMS
)

name=${stage##*/}
dest="$root/${name#.partial-}"
mv -Tn "$stage" "$dest"
[ ! -d "$stage" ] || fail 'Nama cadangan sudah digunakan. Jalankan lagi untuk membuat cadangan baru.'
printf '%s\n' "$dest"
