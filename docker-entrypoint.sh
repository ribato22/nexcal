#!/bin/sh
set -e

echo "🚀 NexCal — Starting production server..."
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Resolve IANA aliases explicitly. Node silently uses UTC for some invalid TZ values.
if ! TZ=$(node -e '
  try {
    const zone = new Intl.DateTimeFormat("en", { timeZone: process.env.TZ }).resolvedOptions().timeZone;
    if (!zone || /^[+-]/.test(zone)) process.exitCode = 1;
    else process.stdout.write(zone);
  } catch {
    process.exitCode = 1;
  }
'); then
  echo "Set NEXCAL_TIMEZONE to a supported IANA time zone, such as Asia/Jakarta or UTC." >&2
  exit 1
fi
export TZ

# Run database migrations
echo "📦 Running database migrations..."
./node_modules/.bin/prisma migrate deploy
echo "✅ Migrations applied successfully"

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🌐 Server starting on port ${PORT:-3000}"

# Execute the main command (node server.js)
exec "$@"
