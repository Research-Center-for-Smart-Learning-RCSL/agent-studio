#!/bin/bash
# Checks that the backups are there, recent and sound, and tells someone when they are not. See docs/backup.md.
# It does not rely on backup.sh having run, so it also catches a cron that never fired. Exit 0 when all is in order,
# 1 when something is not. Run it from cron a few hours after the backup; every run is independent.
set -uo pipefail
umask 077
# Cron's PATH is short; the tests put stand-ins for docker and flock in front of it with BACKUP_PATH_PREFIX.
PATH=${BACKUP_PATH_PREFIX:+$BACKUP_PATH_PREFIX:}/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

DIR=${BACKUP_DIR:-$HOME/backups/studio-daily}
MAX_AGE_HOURS=${MAX_AGE_HOURS:-26}
OFFSITE_MAX_AGE_HOURS=${OFFSITE_MAX_AGE_HOURS:-$MAX_AGE_HOURS}
DRILL_MAX_DAYS=${DRILL_MAX_DAYS:-35}
NOTIFY_REPEAT_HOURS=${NOTIFY_REPEAT_HOURS:-24}

# A missing directory is itself a finding, and the notice needs somewhere to write, so it is made and the check goes on.
mkdir -p "$DIR"
chmod 700 "$DIR"
log() { echo "$(date '+%F %T') check: $*" >> "$DIR/backup.log" 2>/dev/null || true; echo "$*"; }
. "$(cd "$(dirname "$0")" && pwd)/backup-lib.sh"
load_hooks

NOTIFY_SENT=
problems=()
problem() { problems+=("$1"); }
now=$(date +%s)
hours_since() { echo $(( ( now - $1 ) / 3600 )); }

# A dump that is cut short or damaged still looks like a file, so the newest one is opened and read.
check_dump() {
  local f=$1 name end tables listed
  name=$(basename "$f")
  gzip -t "$f" 2>/dev/null || { problem "$name is not a valid gzip file"; return; }
  end=$(gunzip -c "$f" 2>/dev/null | tail -n 5)
  case $end in *"PostgreSQL database dump complete"*) ;; *) problem "$name does not end with the completion marker"; return ;; esac
  tables=$(gunzip -c "$f" 2>/dev/null | grep -c '^CREATE TABLE ')
  [ "$tables" -gt 0 ] || { problem "$name holds no tables"; return; }
  if [ ! -s "$f.counts" ]; then
    problem "$name has no row counts next to it"
  else
    listed=$(grep -c . "$f.counts")
    [ "$tables" -eq "$listed" ] || problem "$name holds $tables tables but its row counts list $listed"
  fi
}

# Reads "<ok|FAIL> <time> <rest>" from a result file and reports a failure or an old success.
check_result() {
  local file=$1 what=$2 max_hours=$3 state stamp rest at
  if [ ! -f "$file" ]; then problem "$what has never reported a result"; return; fi
  read -r state stamp rest < "$file" || true
  if [ "$state" != ok ]; then problem "the last $what failed: ${rest:-no reason recorded}"; return; fi
  at=$(date -d "$stamp" +%s 2>/dev/null) || { problem "the result of $what has no valid time"; return; }
  [ "$(hours_since "$at")" -le "$max_hours" ] || problem "the last good $what was $(hours_since "$at") hours ago (limit $max_hours)"
}

newest=$(ls -1t "$DIR"/agent-studio-daily-*.sql.gz 2>/dev/null | head -n 1)
if [ -z "$newest" ]; then
  problem "there is no dump in $DIR"
else
  age=$(hours_since "$(stat -c %Y "$newest")")
  [ "$age" -le "$MAX_AGE_HOURS" ] || problem "the newest dump, $(basename "$newest"), is $age hours old (limit $MAX_AGE_HOURS)"
  check_dump "$newest"
fi

check_result "$DIR/STATUS" "backup run" "$MAX_AGE_HOURS"
if [ -n "${OFFSITE_COMMAND:-}" ] || [ -f "$DIR/OFFSITE" ]; then
  check_result "$DIR/OFFSITE" "off-host copy" "$OFFSITE_MAX_AGE_HOURS"
fi
check_result "$DIR/DRILL" "restore drill" $(( DRILL_MAX_DAYS * 24 ))

if [ ${#problems[@]} -eq 0 ]; then
  echo "ok: newest dump $(basename "$newest"), all checks pass"
  if [ -f "$DIR/NOTIFIED" ]; then
    notify backup-recovered "Studio backups on $(hostname) are in order again"
    [ -z "$NOTIFY_SENT" ] || rm -f "$DIR/NOTIFIED"
  fi
  # Sent only when all is well, so a service that expects it raises the alarm when it stops, whatever the reason.
  if [ -n "${HEARTBEAT_COMMAND:-}" ]; then
    run_hook heartbeat 30 "$HEARTBEAT_COMMAND" || log "HEARTBEAT_COMMAND failed with status $?"
  fi
  exit 0
fi

printf 'PROBLEM: %s\n' "${problems[@]}"
log "${#problems[@]} problem(s): $(printf '%s; ' "${problems[@]}")"

# The same findings are not repeated at every run: once, again when they change (ages count up and are left out of
# the comparison), and again after NOTIFY_REPEAT_HOURS if nobody has fixed them.
key=$(printf '%s\n' "${problems[@]}" | tr -d '0-9' | cksum | cut -d' ' -f1)
send=1
if [ -f "$DIR/NOTIFIED" ]; then
  read -r old_key old_at < "$DIR/NOTIFIED" || true
  if [ "${old_key:-}" = "$key" ] && [ "$(hours_since "${old_at:-0}")" -lt "$NOTIFY_REPEAT_HOURS" ]; then send=; fi
fi
if [ -n "$send" ]; then
  notify backup-problem "Studio backup problem on $(hostname): $(printf '%s; ' "${problems[@]}")"
  # Remembered only when someone was reached, so a channel that is down is tried again at the next run.
  [ -z "$NOTIFY_SENT" ] || echo "$key $now" > "$DIR/NOTIFIED"
fi
exit 1
