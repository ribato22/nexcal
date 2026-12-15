#!/bin/sh
# Read only the state of this Compose project. Never print environment variables or container logs.
set -eu

if [ "$#" -eq 0 ] && [ -z "${COMPOSE_FILE:-}" ]; then
  set -- -f docker-compose.prod.yml
fi

for service in db app; do
  name=PostgreSQL
  if [ "$service" = app ]; then name=NexCal; fi
  if ! state=$(docker compose "$@" ps -a --format '{{.State}}/{{.Health}}' "$service" 2>/dev/null); then
    echo "Status $name tidak tersedia. Periksa Docker dan konfigurasi proyek Compose."
    exit 1
  fi
  case "$state" in
    running/healthy) echo "$name healthy" ;;
    running/starting)
      echo "$name masih memulai. Tunggu lalu periksa kembali. Jangan hapus volume."
      exit 1 ;;
    running/unhealthy)
      echo "$name unhealthy. Periksa ruang disk dan log lokal layanan $service. Jangan hapus volume."
      exit 1 ;;
    *)
      echo "$name belum berjalan. Periksa nama proyek, berkas Compose, dan status layanan $service."
      exit 1 ;;
  esac
done
