# Shared by backup.sh and backup-check.sh; sourced, never run. Needs DIR and a log function. See docs/backup.md.

# Hook commands (where to send an alert, where to copy a dump) can hold an address or a password, so they live in the
# backup directory and not in the repository. The file is code that runs as this user, so it is read only when it is
# ours and nobody else can write it.
# The file runs once, in a child with a deadline. Only hook settings and changed exports come back. The exports are
# applied when running hooks, so shell options, traps and working directory changes stay out of the backup itself.
HOOKS_PROBLEM=
hook_exports=()
load_hooks() {
  local f=${BACKUP_HOOKS:-$DIR/hooks.env} i
  local -a settings
  HOOKS_PROBLEM=
  hook_exports=()
  [ -f "$f" ] || return 0
  if [ "$(stat -c %u "$f")" != "$(id -u)" ] || [ $(( 0$(stat -c %a "$f") & 022 )) -ne 0 ]; then
    HOOKS_PROBLEM="$f is ignored: it must belong to $(id -un) and not be writable by others (chmod 600)"
  elif ! bash -n "$f" 2>/dev/null; then
    HOOKS_PROBLEM="$f has a syntax error and was not used"
  else
    mapfile -d '' -t settings < <(
      timeout -k 2 "${HOOKS_LOAD_TIMEOUT:-10}" bash -c '
        DIR=$2
        declare -A original_exports=()
        while IFS= read -r name; do
          original_exports[$name]=${!name}
        done < <(compgen -e)
        . "$1" >/dev/null 2>&1 </dev/null
        set +eu
        printf "%s\0" "$NOTIFY_COMMAND" "$OFFSITE_COMMAND" "$HEARTBEAT_COMMAND" \
          "$NOTIFY_TIMEOUT" "$OFFSITE_TIMEOUT" "$HOOK_KILL_AFTER"
        while IFS= read -r name; do
          case $name in
            BACKUP_DIR|BACKUP_FILE|BACKUP_COUNTS_FILE|BACKUP_ENV_FILE|BACKUP_EVENT|BACKUP_MESSAGE|BACKUP_HOST) continue ;;
          esac
          if [[ ! -v original_exports[$name] || ${original_exports[$name]} != "${!name}" ]]; then
            printf "%s=%s\0" "$name" "${!name}"
          fi
        done < <(compgen -e)
      ' _ "$f" "$DIR" 2>/dev/null && printf 'end\0'
    )
    if [ "${#settings[@]}" -lt 7 ] || [ "${settings[-1]}" != end ]; then
      HOOKS_PROBLEM="$f did not run to its end (an exit, a hang or a crash) and was not used"
    else
      NOTIFY_COMMAND=${settings[0]}
      OFFSITE_COMMAND=${settings[1]}
      HEARTBEAT_COMMAND=${settings[2]}
      NOTIFY_TIMEOUT=${settings[3]}
      OFFSITE_TIMEOUT=${settings[4]}
      HOOK_KILL_AFTER=${settings[5]}
      for ((i = 6; i < ${#settings[@]} - 1; i++)); do hook_exports+=("${settings[i]}"); done
    fi
  fi
  if [ -n "$HOOKS_PROBLEM" ]; then
    log "$HOOKS_PROBLEM" || true
  fi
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
  local label=$1 secs=$2 cmd=$3 rc=0 out=/dev/null assignment timeout_path
  { : >> "$DIR/hooks.log"; } 2>/dev/null && out=$DIR/hooks.log
  timeout_path=$(command -v timeout) || return 127
  (
    echo "--- $(date '+%F %T') $label"
    for assignment in "${hook_exports[@]}"; do export "$assignment"; done
    exec "$timeout_path" -k "${HOOK_KILL_AFTER:-5}" "$secs" sh -c "$cmd"
  ) 9>&- >> "$out" 2>&1 || rc=$?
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
