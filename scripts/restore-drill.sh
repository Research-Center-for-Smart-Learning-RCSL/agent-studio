#!/bin/bash
# Restores a dump into a throwaway database and checks it against the live one, without touching either.
# Usage: restore-drill.sh [dump.sql.gz]   (default: the newest daily dump). See docs/backup.md.
set -euo pipefail
umask 077
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

STUDIO_DIR=${STUDIO_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
DIR=${BACKUP_DIR:-$HOME/backups/studio-daily}
DB_USER=${DB_USER:-studio}
cd "$STUDIO_DIR"

file=${1:-$(ls -1t "$DIR"/agent-studio-daily-*.sql.gz 2>/dev/null | head -n 1)}
tmp="restore_drill_$(date +%s)"
log() { echo "$(date '+%F %T') drill: $*" >> "$DIR/backup.log"; echo "$*"; }

errors=$(mktemp)
cleanup() { docker compose exec -T db dropdb -U "$DB_USER" --if-exists "$tmp" >/dev/null 2>&1 || true; rm -f "$errors"; }
fail() {
  trap - ERR
  echo "FAIL $(date -Iseconds) $1" > "$DIR/DRILL"
  log "FAILED: $1"
  exit 1
}
trap cleanup EXIT
trap 'fail "command failed at line $LINENO"' ERR

[ -n "$file" ] && [ -f "$file" ] || fail "no dump to restore"
[ -f "$file.counts" ] || fail "$(basename "$file") has no row counts next to it"

psql_in() { docker compose exec -T db psql -U "$DB_USER" -d "$1" -v ON_ERROR_STOP=1 -X -q -At -F ' ' "${@:2}"; }

docker compose exec -T db createdb -U "$DB_USER" "$tmp"
# The error text of a failed restore quotes the row that failed, which is the application's data, so only the first
# line of it, cut short, goes into the status and the log.
if ! gunzip -c "$file" | docker compose exec -T db psql -U "$DB_USER" -d "$tmp" -v ON_ERROR_STOP=1 -X -q > /dev/null 2> "$errors"; then
  fail "restore failed: $(grep -m1 -E '^(ERROR|gzip|psql)' "$errors" | cut -c1-120)"
fi

restored=$(psql_in "$tmp" -c "select table_schema || '.' || table_name,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
  from information_schema.tables where table_schema in ('public', 'drizzle') and table_type = 'BASE TABLE' order by 1")

# Every table of the live database must be back, with a row count inside the range the live one was in around the dump.
problems=$(awk 'NR==FNR { r[$1] = $2; next }
  { name = $1; lo = ($2 < $3) ? $2 : $3; hi = ($2 < $3) ? $3 : $2
    if (!(name in r)) { print name ": missing"; next }
    if (r[name] + 0 < lo + 0 || r[name] + 0 > hi + 0) print name ": restored " r[name] ", live " $2 " to " $3 }' \
  <(printf '%s\n' "$restored") "$file.counts")
[ -z "$problems" ] || fail "restored database differs from the live one: $(echo "$problems" | tr '\n' ';')"

rows=$(printf '%s\n' "$restored" | awk '{ s += $2 } END { print s + 0 }')
tables=$(printf '%s\n' "$restored" | grep -c .)
echo "ok $(date -Iseconds) $(basename "$file") $tables tables, $rows rows" > "$DIR/DRILL"
log "ok: $(basename "$file") restored, $tables tables, $rows rows, counts match"
