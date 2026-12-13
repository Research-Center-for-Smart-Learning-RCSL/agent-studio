#!/bin/bash
# Daily dump of the Studio database, kept for 14 days. See docs/backup.md.
#   backup.sh          take a dump, verify it, remove old ones
#   backup.sh status   exit 0 only if the last run succeeded and is recent
# A failed run exits non-zero and hands the reason to NOTIFY_COMMAND; OFFSITE_COMMAND copies each good dump elsewhere.
# Both are set in hooks.env next to the dumps, see backup-lib.sh. backup-check.sh is the check that does not depend on this run.
set -euo pipefail
umask 077
# Cron's PATH is short; the tests put stand-ins for docker and flock in front of it with BACKUP_PATH_PREFIX.
PATH=${BACKUP_PATH_PREFIX:+$BACKUP_PATH_PREFIX:}/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

HERE=$(cd "$(dirname "$0")" && pwd)
STUDIO_DIR=${STUDIO_DIR:-$(dirname "$HERE")}
DIR=${BACKUP_DIR:-$HOME/backups/studio-daily}
RETAIN_DAYS=${RETAIN_DAYS:-14}
MIN_KEEP=${MIN_KEEP:-3}
STALE_HOURS=${STALE_HOURS:-26}
CLOCK_SKEW_SECONDS=${CLOCK_SKEW_SECONDS:-300}
DB_USER=${DB_USER:-studio}
DB_NAME=${DB_NAME:-agent_studio}

cd "$STUDIO_DIR"
mkdir -p "$DIR"
chmod 700 "$DIR"

log() { echo "$(date '+%F %T') $*" >> "$DIR/backup.log"; echo "$*"; }
. "$HERE/backup-lib.sh"
load_hooks

if [ "${1:-}" = status ]; then
  [ -f "$DIR/STATUS" ] || { echo "no backup has run yet"; exit 2; }
  read -r state stamp rest < "$DIR/STATUS" || true
  at=$(stamp_epoch "${stamp:-}") || { echo "last run: ${state:-unknown}, but its time is missing or not a time"; exit 1; }
  age=$(( $(date +%s) - at ))
  [ "$age" -ge $(( -CLOCK_SKEW_SECONDS )) ] || { echo "last run: $state, but its time is in the future"; exit 1; }
  echo "last run: $state, $(( age / 3600 )) hours ago ${rest:+($rest)}"
  [ "$state" = ok ] || exit 1
  [ "$age" -le $(( STALE_HOURS * 3600 )) ] || { echo "older than $STALE_HOURS hours"; exit 1; }
  exit 0
fi

# Two runs at once would race on the files, so the second gives up. It leaves STATUS alone: the run that holds the lock
# is a legitimate one, and a failure written here could land after its "ok" while it still copies the dump off the host.
# What the holder does not finish is seen through the RUNNING mark below, and a backup that never comes through through
# the age of the dump.
exec 9>"$DIR/.lock"
flock -n 9 || { log "another backup is running, this run does nothing"; exit 1; }

# Marks that a run is under way, for backup-check.sh to tell a run that was killed from one that is only slow.
date +%s > "$DIR/RUNNING"
trap 'rm -f "$DIR/RUNNING"' EXIT

stamp=$(date +%Y%m%d-%H%M%S)
final="$DIR/agent-studio-daily-$stamp.sql.gz"
part="$final.partial"

fail() {
  trap - ERR
  echo "FAIL $(date -Iseconds) $1" > "$DIR/STATUS"
  log "FAILED: $1"
  rm -f "$part" "$final.counts.partial"
  notify backup-failed "Studio backup failed on $(hostname): $1"
  exit 1
}
trap 'fail "command failed at line $LINENO"' ERR

psql_db() { docker compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -X -q -At -F ' ' "$@"; }

# Rows per table, counted in the tables of the application and of the migrations. Taken before and after the dump,
# which sees one moment in between, so a restore can be checked against the range the live database was in.
counts() {
  psql_db -c "select table_schema || '.' || table_name,
    (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
    from information_schema.tables where table_schema in ('public', 'drizzle') and table_type = 'BASE TABLE' order by 1"
}

before=$(counts)
tables=$(printf '%s\n' "$before" | grep -c . || true)
[ "$tables" -gt 0 ] || fail "the database has no tables"

docker compose exec -T db pg_dump -U "$DB_USER" -d "$DB_NAME" | gzip > "$part"
after=$(counts)

# A dump that is cut short still looks like a file, so it is checked three ways before it counts.
gzip -t "$part" || fail "the dump is not a valid gzip file"
gunzip -c "$part" | tail -n 5 | grep -q "PostgreSQL database dump complete" || fail "the dump does not end with the completion marker"
dumped=$(gunzip -c "$part" | grep -c '^CREATE TABLE ')
[ "$dumped" -eq "$tables" ] || fail "the dump holds $dumped tables, the database has $tables"

awk 'NR==FNR { b[$1] = $2; next } { print $1, b[$1], $2 }' <(printf '%s\n' "$before") <(printf '%s\n' "$after") > "$final.counts.partial"
mv "$final.counts.partial" "$final.counts"
mv "$part" "$final"
size=$(stat -c %s "$final")
echo "ok $(date -Iseconds) $(basename "$final") ${size}B" > "$DIR/STATUS"
echo "$(date -Iseconds) $(basename "$final")" > "$DIR/LAST_OK"
log "ok: $(basename "$final") $size bytes, $tables tables"

# The dump holds API keys encrypted with SECRETS_KEY, which is in .env and not in the dump: without it a restored
# database cannot decrypt them. So the file is kept next to the dumps, the last two versions of it.
if [ -f .env ] && ! cmp -s .env "$DIR/env.latest"; then
  [ ! -f "$DIR/env.latest" ] || mv "$DIR/env.latest" "$DIR/env.previous"
  cp .env "$DIR/env.latest"
  log "saved .env, it changed"
fi

# Retention: only dumps older than RETAIN_DAYS go, and the newest MIN_KEEP never do, so a wrong clock cannot empty the directory.
now=$(date +%s)
n=0
for f in $(ls -1t "$DIR"/agent-studio-daily-*.sql.gz); do
  n=$((n + 1))
  [ "$n" -gt "$MIN_KEEP" ] || continue
  if [ $(( now - $(stat -c %Y "$f") )) -gt $(( RETAIN_DAYS * 86400 )) ]; then
    rm -f "$f" "$f.counts"
    log "removed $(basename "$f")"
  fi
done

# A copy that lives only on this host does not survive losing the host. The dump is good either way, so a failed copy
# is recorded apart from STATUS, reported, and makes the run exit non-zero without removing anything.
offsite_failed=
if [ -n "${OFFSITE_COMMAND:-}" ]; then
  if BACKUP_DIR=$DIR BACKUP_FILE=$final BACKUP_COUNTS_FILE=$final.counts BACKUP_ENV_FILE=$DIR/env.latest     run_hook "off-host copy of $(basename "$final")" "${OFFSITE_TIMEOUT:-1800}" "$OFFSITE_COMMAND"; then
    echo "ok $(date -Iseconds) $(basename "$final")" > "$DIR/OFFSITE"
    log "off-host copy ok: $(basename "$final")"
  else
    rc=$?
    echo "FAIL $(date -Iseconds) $(basename "$final") (status $rc)" > "$DIR/OFFSITE"
    log "FAILED: off-host copy of $(basename "$final")"
    notify offsite-failed "Studio backup was taken on $(hostname) but its off-host copy failed, see hooks.log"
    offsite_failed=1
  fi
fi

# The log is only for reading, so it does not grow without bound.
tail -n 1000 "$DIR/backup.log" > "$DIR/backup.log.tmp" && mv "$DIR/backup.log.tmp" "$DIR/backup.log"
[ -z "$offsite_failed" ] || exit 1
