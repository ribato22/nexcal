#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
project="nexcal-smoke-$(openssl rand -hex 5)"
port="${NEXCAL_TEST_PORT:-3300}"

set -- docker compose -p "$project" --env-file "$test_dir/.env" -f docker-compose.prod.yml "$@"
if [ -n "${NEXCAL_SMOKE_IMAGE:-}" ]; then
  export NEXCAL_IMAGE="$NEXCAL_SMOKE_IMAGE"
  set -- "$@" -f docker-compose.image.yml
fi
cleanup() {
  if [ -f "$test_dir/.env" ]; then "$@" down --volumes || true; fi
  rm -f "$test_dir/.env" "$test_dir/page.html" "$test_dir/ready.headers" "$test_dir/ready.body"
  rmdir "$test_dir"
}
trap 'cleanup "$@"' EXIT
trap 'exit 1' INT TERM

unset POSTGRES_PASSWORD POSTGRES_USER POSTGRES_DB AUTH_SECRET NEXCAL_TIMEZONE
if docker compose --env-file .env.production.example -f docker-compose.prod.yml config --quiet 2>/dev/null; then
  echo 'The blank production template must require credentials.' >&2
  exit 1
fi
sh scripts/init-env.sh "$test_dir/.env"
export APP_PORT="$port" NEXT_PUBLIC_APP_URL="http://127.0.0.1:$port" APP_BIND_ADDRESS=127.0.0.1
SEED_PASSWORD=$(openssl rand -hex 16)
export SEED_PASSWORD
if [ -n "${NEXCAL_SMOKE_IMAGE:-}" ]; then
  "$@" up -d --no-build --wait
else
  "$@" up -d --build --wait
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "built_image=$("$@" images -q app)" >> "$GITHUB_OUTPUT"
  fi
fi
"$@" exec -T app node -e '
  const date = new Date("2026-03-31T18:30:00Z");
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== "Asia/Jakarta" ||
      date.getMonth() !== 3 || date.getDate() !== 1 || date.getHours() !== 1) process.exit(1);
'
curl -fsS --max-time 5 "http://127.0.0.1:$port/" > "$test_dir/page.html"
grep -q 'Asia/Jakarta' "$test_dir/page.html"

# Deployments predating the setting used UTC. A typo must stop startup before migrations.
NEXCAL_TIMEZONE='' "$@" run --rm --no-deps -T app node -e '
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== "UTC") process.exit(1);
'
if invalid_zone=$(NEXCAL_TIMEZONE='Invalid/Clinic' "$@" run --rm --no-deps -T app true 2>&1); then
  echo 'An invalid practice time zone was accepted.' >&2
  exit 1
fi
case "$invalid_zone" in
  *"Running database migrations"*) exit 1 ;;
  *NEXCAL_TIMEZONE*) ;;
  *) echo 'Missing time zone configuration error.' >&2; exit 1 ;;
esac

db() {
  "$@" exec -T db psql -X -v ON_ERROR_STOP=1 -U nexcal_admin -d nexcal_db
}

test "$(echo 'SELECT count(*) FROM "users";' | "$@" exec -T db psql -XAt -U nexcal_admin -d nexcal_db)" = 0
db "$@" < tests/booking-slots.sql

# A legacy database may contain bookings with no management token.
"$@" exec -T db createdb -U nexcal_admin nexcal_legacy
legacy() {
  "$@" exec -T db psql -X -v ON_ERROR_STOP=1 -U nexcal_admin -d nexcal_legacy
}
for migration in prisma/migrations/20260225*/migration.sql; do
  legacy "$@" < "$migration"
done
legacy "$@" <<'SQL'
INSERT INTO "users" ("id", "email", "hashed_password", "name", "updated_at")
VALUES ('legacy-provider', 'legacy@example.invalid', 'unused', 'Legacy Provider', now());
INSERT INTO "service_types" ("id", "user_id", "name", "duration")
VALUES ('legacy-service', 'legacy-provider', 'Legacy Service', 30);
INSERT INTO "bookings" ("id", "user_id", "service_type_id", "date", "start_time",
  "end_time", "patient_name", "patient_phone", "updated_at")
VALUES ('legacy-booking', 'legacy-provider', 'legacy-service', '2035-01-08',
  '2035-01-08 09:00', '2035-01-08 09:30', 'Synthetic', '0000000000', now());
SQL
legacy "$@" < prisma/migrations/20260228160000_restore_booking_schema/migration.sql
test "$("$@" exec -T db psql -XAt -U nexcal_admin -d nexcal_legacy -c \
  'SELECT count(*) FROM bookings WHERE id = '\''legacy-booking'\'' AND management_token IS NOT NULL')" = 1

legacy "$@" <<'SQL'
INSERT INTO bookings (id, user_id, service_type_id, date, start_time, end_time, patient_name,
  patient_phone, updated_at, management_token, status, total_price, dp_amount, payment_status, payment_gateway)
SELECT 'legacy-cash-' || n, 'legacy-provider', 'legacy-service', CURRENT_DATE, now(),
  now() + interval '30 minutes', 'Fixture', '0000000000', now(), 'legacy-token-' || n, 'COMPLETED',
  CASE WHEN n = 4 THEN 0 ELSE 100000 END, 50000,
  CASE WHEN n = 3 THEN 'UNPAID'::"PaymentStatus" ELSE 'PAID'::"PaymentStatus" END,
  CASE WHEN n = 1 THEN 'MIDTRANS' ELSE NULL END
FROM generate_series(1,4) n;
SQL
for migration in prisma/migrations/20261202*/migration.sql; do
  legacy "$@" < "$migration"
done
legacy "$@" <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM bookings WHERE id IN ('legacy-cash-1','legacy-cash-2')
        AND payment_status = 'REVIEW' AND legacy_payment_review) <> 2
     OR (SELECT count(*) FROM bookings WHERE id = 'legacy-cash-3' AND payment_status = 'UNPAID') <> 1
     OR (SELECT count(*) FROM bookings WHERE id = 'legacy-cash-4' AND payment_status = 'PAID') <> 1
     OR EXISTS (SELECT 1 FROM payment_receipts) THEN
    RAISE EXCEPTION 'Unexpected balance or receipt after upgrading historical payments';
  END IF;
END $$;
SQL

# Exercise the first-owner CLI inside the final application image on its own install.
"$@" exec -T db createdb -U nexcal_admin nexcal_first_owner
"$@" exec -T app sh -ec '
  export DATABASE_URL="${DATABASE_URL%/*}/nexcal_first_owner"
  ./node_modules/.bin/prisma migrate deploy
  node prisma/first-owner.mjs --stdin
' <<'JSON'
{"organization":"Smoke practice","name":"Smoke Owner","email":"owner@example.invalid","password":"local smoke fixture only"}
JSON
test "$("$@" exec -T db psql -XAt -U nexcal_admin -d nexcal_first_owner -c \
  "SELECT count(*) FROM users WHERE role = 'OWNER' AND email = 'owner@example.invalid'")" = 1
test "$("$@" exec -T db psql -XAt -U nexcal_admin -d nexcal_first_owner -c 'SELECT count(*) FROM bookings')" = 0

# Both operator commands are shipped in images starting with v2.12.0.
has_operator_tools=$("$@" exec -T app node -p \
  'const [major, minor] = require("./package.json").version.split(".").map(Number); major > 2 || (major === 2 && minor >= 12)')
if [ "$has_operator_tools" = true ]; then
  "$@" exec -T app node --check scripts/check-public-https.mjs
  "$@" exec -T app sh -ec '
    export DATABASE_URL="${DATABASE_URL%/*}/nexcal_first_owner"
    node prisma/recover-owner.mjs --stdin
  ' <<'JSON'
{"email":"owner@example.invalid","password":"updated smoke fixture only"}
JSON
  test "$("$@" exec -T db psql -XAt -U nexcal_admin -d nexcal_first_owner -c \
    "SELECT session_version FROM users WHERE role = 'OWNER' AND email = 'owner@example.invalid'")" = 1
fi

"$@" exec -T app ./node_modules/.bin/prisma db seed
curl -fsS --max-time 5 "http://127.0.0.1:$port/" > "$test_dir/page.html"
grep -q 'Dr. Budi Santoso' "$test_dir/page.html"
grep -q 'Bidan Sari Dewi' "$test_dir/page.html"

# Older release images have no readiness route; their login probe was exercised at startup.
if [ -z "${NEXCAL_SMOKE_IMAGE:-}" ] || "$@" exec -T app sh -c 'test -n "$NEXCAL_HEALTH_PATH"'; then
  test "$("$@" exec -T app printenv NEXCAL_HEALTH_PATH)" = /api/health/ready
  probe() {
    curl -sS --max-time 4 -D "$test_dir/ready.headers" -o "$test_dir/ready.body" \
      -w '%{http_code}' "http://127.0.0.1:$port/api/health/ready"
  }
  app_id=$("$@" ps -q app)
  started=$(docker inspect -f '{{.State.StartedAt}}' "$app_id")
  test "$(probe)" = 200
  grep -iq '^cache-control: no-store' "$test_dir/ready.headers"
  "$@" stop db
  test "$(probe)" = 503
  test ! -s "$test_dir/ready.body"
  grep -iq '^cache-control: no-store' "$test_dir/ready.headers"
  "$@" start db
  attempt=0
  until [ "$(probe)" = 200 ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 30 ] || { echo 'Readiness did not recover after PostgreSQL restarted.' >&2; exit 1; }
    sleep 1
  done
  test "$started" = "$(docker inspect -f '{{.State.StartedAt}}' "$app_id")"
  echo 'Database readiness returned 200, 503 with PostgreSQL stopped, then 200 without restarting NexCal.'
fi

echo 'Docker startup, migrations, first owner, booking constraints, and explicit demo seed passed.'
