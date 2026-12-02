#!/bin/sh
set -eu

root=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
cd "$work"
cleanup() {
  rm -f .env winner.env 'another clinic.env' symlink dangling dir-link output partial.env fake-bin/openssl
  rmdir fake-bin clinic-directory
  cd /
  rmdir "$work"
}
trap cleanup 0
mkdir fake-bin clinic-directory
init() { sh "$root/scripts/init-env.sh" "$@"; }
check_env() {
  grep -Eq '^POSTGRES_PASSWORD=[a-f0-9]{64}$' "$1"
  grep -Eq '^AUTH_SECRET=[a-f0-9]{64}$' "$1"
  grep -qx 'NEXCAL_TIMEZONE=Asia/Jakarta' "$1"
  grep -qx 'APP_BIND_ADDRESS=127.0.0.1' "$1"
  grep -qx 'SEED_PASSWORD=' "$1"
  test "$(stat -c '%a' "$1")" = 600
}

init > output 2>&1
check_env .env
if grep -Eq '[a-f0-9]{64}' output; then exit 1; fi
init 'another clinic.env' > output
check_env 'another clinic.env'
for key in POSTGRES_PASSWORD AUTH_SECRET; do
  if [ "$(grep "^$key=" .env)" = "$(grep "^$key=" 'another clinic.env')" ]; then exit 1; fi
done

before=$(cksum < .env)
ln -s .env symlink
ln -s missing.env dangling
ln -s clinic-directory dir-link
for target in .env symlink dangling clinic-directory dir-link; do
  if init "$target" > output 2>&1; then exit 1; fi
done
test "$(cksum < .env)" = "$before"
test ! -e missing.env
test -z "$(ls -A clinic-directory)"

init winner.env > /dev/null 2>&1 & first=$!
init winner.env > /dev/null 2>&1 & second=$!
wins=0
for pid in "$first" "$second"; do
  if wait "$pid"; then wins=$((wins + 1)); fi
done
test "$wins" -eq 1
check_env winner.env

# A failed random generator must never publish a half-written file.
ln -s /bin/false fake-bin/openssl
if PATH="$work/fake-bin:$PATH" init partial.env > output 2>&1; then exit 1; fi
test ! -e partial.env
test -z "$(find . -name '.nexcal-env.*' -print)"
echo 'Self-host configuration, private permissions, concurrent creation and failure cleanup passed.'
