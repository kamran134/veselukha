#!/usr/bin/env bash
# Daily PostgreSQL backup: custom-format dump into /var/backups/veselukha/<date>.dump, keeps the last 14.
# Installed by hand on the server and run from cron, e.g.:  17 3 * * * /usr/local/bin/veselukha-backup
set -euo pipefail

DIR=/opt/veselukha
OUT=/var/backups/veselukha
KEEP=14

mkdir -p "$OUT"
chmod 700 "$OUT"  # dumps hold player names
cd "$DIR"
tmp="$OUT/.partial.$$"
trap 'rm -f "$tmp"' EXIT
docker compose -f deploy/compose.yml exec -T db pg_dump -U veselukha -d veselukha -Fc >"$tmp"
[ -s "$tmp" ] || { echo "empty dump" >&2; exit 1; }
mv "$tmp" "$OUT/$(date +%F).dump"
trap - EXIT
# Drop all but the newest $KEEP dumps.
ls -1t "$OUT"/*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
echo "backup ok: $(date +%F).dump"
