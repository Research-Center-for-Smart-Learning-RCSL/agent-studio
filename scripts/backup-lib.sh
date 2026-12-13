# Shared by backup.sh and backup-check.sh; sourced, never run. Needs DIR and a log function. See docs/backup.md.

# Hook commands (where to send an alert, where to copy a dump) can hold an address or a password, so they live in the
# backup directory and not in the repository. The file is code that runs as this user, so it is read only when it is
# ours and nobody else can write it.
# A file that cannot be used must never stop the backup or its check, so a child shell runs it first (syntax, an exit,
# a hang) and it is sourced here only when that child came to the end. Why it was not used is left in HOOKS_PROBLEM,
# which backup-check.sh reports: a channel that silently does not exist is worse than one that is known to be down.
HOOKS_PROBLEM=
load_hooks() {
  local f=${BACKUP_HOOKS:-$DIR/hooks.env} flags=$- reached_end
  HOOKS_PROBLEM=
  [ -f "$f" ] || return 0
  if [ "$(stat -c %u "$f")" != "$(id -u)" ] || [ $(( 0$(stat -c %a "$f") & 022 )) -ne 0 ]; then
    HOOKS_PROBLEM="$f is ignored: it must belong to $(id -un) and not be writable by others (chmod 600)"
  elif ! bash -n "$f" 2>/dev/null; then
    HOOKS_PROBLEM="$f has a syntax error and was not used"
  else
    reached_end=$(timeout -k 2 "${HOOKS_LOAD_TIMEOUT:-10}" bash -c 'set +eu; . "$1" >/dev/null 2>&1 </dev/null; echo end' _ "$f" 2>/dev/null) || true
    [ "$reached_end" = end ] || HOOKS_PROBLEM="$f did not run to its end (an exit, a hang or a crash) and was not used"
  fi
  if [ -n "$HOOKS_PROBLEM" ]; then
    log "$HOOKS_PROBLEM"
    return 0
  fi
  set +eu
  . "$f" >/dev/null 2>&1 </dev/null
  case $flags in *e*) set -e ;; *) set +e ;; esac
  case $flags in *u*) set -u ;; *) set +u ;; esac
  return 0
}

# stamp_epoch <time>: the epoch seconds of an ISO 8601 time with an offset, as `date -Iseconds` and JavaScript write it.
# Prints nothing and fails for anything else; `date -d ""` would otherwise mean midnight today.
stamp_epoch() {
  [[ $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})$ ]] || return 1
  date -d "$1" +%s 2>/dev/null
}

# run_hook <label> <seconds> <command>: the output goes to hooks.log, the status comes back, the caller never aborts.
# The command does not get the lock of the backup (fd 9): a copy that leaves a process behind would otherwise keep every
# later backup out. A log that cannot be opened must not stop the hook, so it is tried first. A command that ignores
# the request to stop is killed HOOK_KILL_AFTER seconds after its time is up.
run_hook() {
  local label=$1 secs=$2 cmd=$3 rc=0 out=/dev/null
  { : >> "$DIR/hooks.log"; } 2>/dev/null && out=$DIR/hooks.log
  { echo "--- $(date '+%F %T') $label"; timeout -k "${HOOK_KILL_AFTER:-5}" "$secs" sh -c "$cmd" 9>&-; } >> "$out" 2>&1 || rc=$?
  if [ "$out" != /dev/null ]; then
    { tail -n 500 "$out" > "$out.tmp" && mv "$out.tmp" "$out"; } 2>/dev/null || true
  fi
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
