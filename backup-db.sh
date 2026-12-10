#!/usr/bin/env bash
# Backup harian database juragan_fx (pg_dump custom format). Dijalankan via cron.
# Password dibaca dari DATABASE_URL di .env saat runtime, tidak disimpan di script ini.
set -euo pipefail
cd /var/www/juragan-fx
BACKUP_DIR=/home/ubuntu/backups/juragan-fx
mkdir -p "$BACKUP_DIR"
URL=$(python3 -c 'import pathlib; print([l.split("=",1)[1].strip() for l in pathlib.Path(".env").read_text().splitlines() if l.startswith("DATABASE_URL=")][0])')
TS=$(date +%Y%m%d_%H%M)
FILE="$BACKUP_DIR/juragan_fx_${TS}.dump"
pg_dump -Fc "$URL" -f "$FILE"
# Verifikasi: dump harus bisa dibaca kembali
pg_restore --list "$FILE" >/dev/null
find "$BACKUP_DIR" -name 'juragan_fx_*.dump' -mtime +6 -delete
echo "$(date -Iseconds) backup OK: $FILE ($(stat -c%s "$FILE") bytes)"
