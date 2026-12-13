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
MAX_RUN_HOURS=${MAX_RUN_HOURS:-6}
NOTIFY_REPEAT_HOURS=${NOTIFY_REPEAT_HOURS:-24}
# Cron starts a few seconds either side of the minute, so "once a day" is judged with this much room, not to the second.
NOTIFY_MARGIN_MINUTES=${NOTIFY_MARGIN_MINUTES:-30}
CLOCK_SKEW_SECONDS=${CLOCK_SKEW_SECONDS:-300}

# A missing directory is itself a finding, and the notice needs somewhere to write, so it is made and the check goes on.
# One that exists is not touched: it was set up by someone, and the check has no business changing its mode.
if [ ! -d "$DIR" ]; then
  mkdir -p "$DIR" && chmod 700 "$DIR"
fi
log() { echo "$(date '+%F %T') check: $*" >> "$DIR/backup.log" 2>/dev/null || true; echo "$*"; }
. "$(cd "$(dirname "$0")" && pwd)/backup-lib.sh"
load_hooks

NOTIFY_SENT=
problems=()
problem() { problems+=("$1"); }
now=$(date +%s)
[ -z "$HOOKS_PROBLEM" ] || problem "$HOOKS_PROBLEM"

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
    # Even an empty table has a COPY header. Require a completed COPY block with a data row.
    if awk '($2 + 0) > 0 || ($3 + 0) > 0 { found = 1 } END { exit !found }' "$f.counts"; then
      if ! gunzip -c "$f" 2>/dev/null | awk '
        block && $0 == "\\." { if (rows) found = 1; block = rows = 0; next }
        block { rows++; next }
        /^COPY .* FROM stdin;$/ { block = 1 }
        END { exit !found }
      '; then
        problem "$name lists rows in its row counts but holds no table data"
      fi
    fi
  fi
}

# Reads "<ok|FAIL> <time> <rest>" from a result file and reports a failure or an old success. With show_reason "no" the
# reason of a failure stays in the file and the log: the text of a failed restore can quote a row of the application's
# data, and this message goes to an outside channel.
check_result() {
  local file=$1 what=$2 max_hours=$3 show_reason=${4:-yes} state stamp rest at age
  if [ ! -f "$file" ]; then problem "$what has never reported a result"; return; fi
  read -r state stamp rest < "$file" || true
  if [ "${state:-}" != ok ]; then
    if [ "$show_reason" = yes ]; then problem "the last $what failed: ${rest:-no reason recorded}"; else problem "the last $what failed, see $file and $DIR/backup.log"; fi
    return
  fi
  at=$(stamp_epoch "${stamp:-}") || { problem "the result of $what has no valid time"; return; }
  age=$(( now - at ))
  [ "$age" -ge $(( -CLOCK_SKEW_SECONDS )) ] || { problem "the result of $what is dated in the future"; return; }
  [ "$age" -le $(( max_hours * 3600 )) ] || problem "the last good $what was $(( age / 3600 )) hours ago (limit $max_hours)"
}

# The newest dump is the one with the newest time in its name, not the newest file: a file with a wrong date, whether
# touched or from a clock that jumped, must not hide the real newest. One dated in the future is a finding of its own.
newest=
newest_at=
any_dump=
while IFS= read -r f; do
  any_dump=1
  name=$(basename "$f")
  stamp=${name#agent-studio-daily-}
  stamp=${stamp%.sql.gz}
  named=
  if [[ $stamp =~ ^([0-9]{4})([0-9]{2})([0-9]{2})-([0-9]{2})([0-9]{2})([0-9]{2})$ ]]; then
    named=$(date -d "${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]} ${BASH_REMATCH[4]}:${BASH_REMATCH[5]}:${BASH_REMATCH[6]}" +%s 2>/dev/null) || named=
  fi
  [ -n "$named" ] || { problem "$name has no valid time in its name"; continue; }
  modified=$(stat -c %Y "$f")
  if [ "$named" -gt $(( now + CLOCK_SKEW_SECONDS )) ] || [ "$modified" -gt $(( now + CLOCK_SKEW_SECONDS )) ]; then
    problem "$name is dated in the future"
    continue
  fi
  newest=$f
  # The older of the two times counts, so touching an old dump does not make it new.
  newest_at=$modified
  [ "$named" -ge "$newest_at" ] || newest_at=$named
  break
done < <(ls -1 "$DIR"/agent-studio-daily-*.sql.gz 2>/dev/null | sort -r)

if [ -z "$newest" ]; then
  if [ -z "$any_dump" ]; then problem "there is no dump in $DIR"; else problem "there is no dump in $DIR that is not dated in the future"; fi
else
  age=$(( now - newest_at ))
  [ "$age" -le $(( MAX_AGE_HOURS * 3600 )) ] || problem "the newest dump, $(basename "$newest"), is $(( age / 3600 )) hours old (limit $MAX_AGE_HOURS)"
  check_dump "$newest"
fi

check_result "$DIR/STATUS" "backup run" "$MAX_AGE_HOURS"
# A leftover OFFSITE file from a copy that was set up once does not keep this check on after the command is removed.
if [ -n "${OFFSITE_COMMAND:-}" ]; then
  check_result "$DIR/OFFSITE" "off-host copy" "$OFFSITE_MAX_AGE_HOURS"
fi
check_result "$DIR/DRILL" "restore drill" $(( DRILL_MAX_DAYS * 24 )) no

# backup.sh marks a run while it works and removes the mark when it ends, however it ends; one that stays was killed.
if [ -f "$DIR/RUNNING" ]; then
  read -r started < "$DIR/RUNNING" || true
  if [[ ${started:-} =~ ^[0-9]+$ ]] && started=$(date -d "@$started" +%s 2>/dev/null); then
    if [ "$started" -gt $(( now + CLOCK_SKEW_SECONDS )) ]; then
      problem "the running mark in $DIR/RUNNING is dated in the future"
    elif [ $(( now - started )) -gt $(( MAX_RUN_HOURS * 3600 )) ]; then
      problem "a backup has been running since $(date -d "@$started" '+%F %T'), more than $MAX_RUN_HOURS hours: it was killed or is stuck"
    fi
  else
    problem "the running mark in $DIR/RUNNING is not a time"
  fi
fi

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
# the comparison), and again after NOTIFY_REPEAT_HOURS if nobody has fixed them. A record that cannot be read counts
# as none, so a damaged file means a message too many and never silence.
key=$(printf '%s\n' "${problems[@]}" | tr -d '0-9' | cksum | cut -d' ' -f1)
send=1
if [ -f "$DIR/NOTIFIED" ]; then
  read -r old_key old_at < "$DIR/NOTIFIED" || true
  if [ "${old_key:-}" = "$key" ] && [[ ${old_at:-} =~ ^[0-9]+$ ]] && [ "$old_at" -le "$now" ] \
    && [ $(( now - old_at )) -lt $(( NOTIFY_REPEAT_HOURS * 3600 - NOTIFY_MARGIN_MINUTES * 60 )) ]; then
    send=
  fi
fi
if [ -n "$send" ]; then
  notify backup-problem "Studio backup problem on $(hostname): $(printf '%s; ' "${problems[@]}")"
  # Remembered only when someone was reached, so a channel that is down is tried again at the next run.
  [ -z "$NOTIFY_SENT" ] || echo "$key $now" > "$DIR/NOTIFIED"
fi
exit 1
