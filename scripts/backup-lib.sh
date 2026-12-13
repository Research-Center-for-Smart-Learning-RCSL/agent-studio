# Shared by backup.sh and backup-check.sh; sourced, never run. Needs DIR and a log function. See docs/backup.md.

# Hook commands (where to send an alert, where to copy a dump) can hold an address or a password, so they live in the
# backup directory and not in the repository. The file is code that runs as this user, so it is read only when it is
# ours and nobody else can write it.
load_hooks() {
  local f=${BACKUP_HOOKS:-$DIR/hooks.env}
  [ -f "$f" ] || return 0
  if [ "$(stat -c %u "$f")" != "$(id -u)" ] || [ $(( 0$(stat -c %a "$f") & 022 )) -ne 0 ]; then
    log "ignoring $f: it must belong to $(id -un) and not be writable by others"
    return 0
  fi
  . "$f"
}

# run_hook <label> <seconds> <command>: the output goes to hooks.log, the status comes back, the caller never aborts.
run_hook() {
  local label=$1 secs=$2 cmd=$3 rc=0
  { echo "--- $(date '+%F %T') $label"; timeout "$secs" sh -c "$cmd"; } >> "$DIR/hooks.log" 2>&1 || rc=$?
  tail -n 500 "$DIR/hooks.log" > "$DIR/hooks.log.tmp" && mv "$DIR/hooks.log.tmp" "$DIR/hooks.log"
  return "$rc"
}

# notify <event> <message>: hands the message to NOTIFY_COMMAND in BACKUP_EVENT, BACKUP_MESSAGE and BACKUP_HOST.
# It always returns 0, so a broken channel never changes what the caller does, and says whether anyone was reached in
# NOTIFY_SENT (1 or empty). When no command is set the log says nobody was told.
notify() {
  NOTIFY_SENT=
  if [ -z "${NOTIFY_COMMAND:-}" ]; then
    log "no NOTIFY_COMMAND is set, so nobody was told: $2"
    return 0
  fi
  if BACKUP_EVENT=$1 BACKUP_MESSAGE=$2 BACKUP_HOST=$(hostname) run_hook "notify $1" "${NOTIFY_TIMEOUT:-30}" "$NOTIFY_COMMAND"; then
    NOTIFY_SENT=1
    log "notified ($1)"
  else
    log "NOTIFY_COMMAND failed with status $?, so nobody was told: $2"
  fi
  return 0
}
