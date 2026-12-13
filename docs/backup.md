# Backup and restore

Studio's database holds what cannot be rebuilt from OpenAI: the agents and their versions, the stored project keys, the audit log, and, since the class features, rosters with student numbers and names. It is dumped once a day, and the dump is checked by restoring it. This page says what runs, where the files are, what a failure looks like, and how to restore.

## What runs

`scripts/backup.sh` runs from the cron of the `sysadmin` user on lab-100-18 at 02:30 every day. It writes a plain `pg_dump` of the `agent_studio` database, compressed, to `~/backups/studio-daily/agent-studio-daily-<date>.sql.gz`, and before accepting the file it checks three things: that it is valid gzip, that it ends with the completion marker `pg_dump` writes last, and that it holds as many tables as the database has. A dump cut short by a full disk or a killed process still looks like a file, which is why the checks exist. Next to each dump is a `.counts` file with the number of rows of every table, counted just before and just after the dump.

Dumps older than 14 days are removed, but the newest three are never removed, so a wrong clock cannot empty the directory. The directory is mode 700 and the files 600, because a dump holds names and student numbers.

The dump contains the project keys encrypted with `SECRETS_KEY`, and `SECRETS_KEY` lives in `.env`, not in the database. A restored database without it cannot decrypt a single key, so the script also keeps `.env` as `env.latest` in the same directory (and the version before it as `env.previous`) whenever it changes.

`scripts/restore-drill.sh` restores the newest dump into a throwaway database inside the same PostgreSQL container, compares it with the `.counts` file, and drops it. It fails if the restore reports any error, if a table of the live database is missing, or if a restored row count lies outside the range the live count was in around the dump. A range is used because the audit log and request log grow while the dump runs. It runs from cron on the first of every month at 03:00, and by hand after any change to the backup.

## Telling whether it works

A failed run exits non-zero, writes `FAIL` and the reason to `STATUS`, removes what it had half written, and leaves the previous dumps alone. `backup.sh status` prints the last result and exits non-zero unless the last run succeeded and is no more than 26 hours old, counted to the second; a `STATUS` without a readable time counts as a failure. `STATUS`, `LAST_OK` (the time and name of the last good dump) and `DRILL` in the backup directory hold the results of the daily run, the last success and the monthly drill, and `backup.log` keeps the last thousand lines.

A run that fails cannot report that cron never started it, so a second script, `scripts/backup-check.sh`, looks at the directory instead of trusting the run. It fails when there is no dump, when the newest one is older than 26 hours, when that dump is not valid gzip, does not end with the completion marker, holds no tables, lacks a `.counts` file that lists the same tables, or holds no table data although the counts list rows, when `STATUS` says the last run failed, when an off-host copy is set up and its last result is a failure or too old, and when the restore drill has failed or is more than 35 days old. It is meant to run from cron a few hours after the backup. It opens and reads the newest dump on every run, so a dump damaged after it was written is found as well.

The age of a dump is not taken from its modification time alone, because `touch` or a wrong clock can make an old file look new. The time in the file name (`agent-studio-daily-YYYYMMDD-HHMMSS`) is compared with it, the older of the two counts, and a dump dated in the future is reported as a problem and not used as the newest one. A result file (`STATUS`, `OFFSITE`, `DRILL`) whose time is empty or not a time is a failure. `backup.sh` also leaves a `RUNNING` mark with its start time while it works and removes it however it ends; the check reports a mark older than 6 hours, which is what a run killed by a reboot or by `kill -9` leaves behind. The check does not change the mode of a backup directory that already exists, and the off-host result is asked about only while `OFFSITE_COMMAND` is set, so an old `OFFSITE` file does not keep the question alive after the command is removed.

When another backup holds the lock, the second run logs it and exits without writing `STATUS` and without a notice. It is not a failure of the backup: the run that holds the lock is legitimate, and a `FAIL` written by the second one could land after the first one's `ok` and make a good backup look failed. If the first run never ends, the `RUNNING` mark and the age of the dump report it.

A manual run of `backup.sh` writes a fresh `STATUS` and a fresh dump, so one made by hand after a missed cron run hides that the cron did not fire; the check sees a recent good dump and passes. This is accepted, since telling the two apart would need a record of who started the run, and the result a person wants after a manual run is exactly a good backup. The cron entry itself is watched by `HEARTBEAT_COMMAND`, which stops arriving when the check stops running, and by the age of the dump the next day.

Both scripts hand a message to a command of the operator's choosing, so the channel can be changed without touching the scripts. The commands are set in `hooks.env` in the backup directory, which holds an address or a password and therefore stays out of the repository. It is a shell file and runs as the backup user, so the scripts read it only if the user owns it and nobody else can write it. Set it with `chmod 600 hooks.env`: the `sysadmin` user has umask 002, so a file made with an editor is mode 664, which is ignored.

```sh
NOTIFY_COMMAND='...'      # run on a failure and when things are in order again; the message is in $BACKUP_MESSAGE
OFFSITE_COMMAND='...'     # run after every good dump; $BACKUP_FILE is the dump, $BACKUP_COUNTS_FILE its counts
HEARTBEAT_COMMAND='...'   # run by backup-check.sh only when every check passes
```

A `hooks.env` that is ignored, has a syntax error, calls `exit` or does not end within 10 seconds is never allowed to stop a backup, its status or the check. The scripts evaluate it once in a child shell with a deadline. They log the reason in `backup.log`, and `backup-check.sh` reports it as a problem and exits 1, because a channel that silently does not exist is worse than one that is known to be down. The shell's output is discarded. Hook settings and variables exported by the file are available to the hook commands.

`$BACKUP_EVENT` names the case (`backup-failed`, `offsite-failed`, `backup-problem`, `backup-recovered`) and `$BACKUP_HOST` the host. The output of every hook goes to `hooks.log` in the backup directory, and a hook runs even when that file cannot be written. A hook does not inherit the lock of the backup. A hook that fails or runs longer than its limit (30 seconds for a notification, 30 minutes for a copy; killed 5 seconds later if it ignores the request to stop) is logged and never changes what the run does, so a broken channel cannot hide a failure; when no `NOTIFY_COMMAND` is set the log says that nobody was told. `backup-check.sh` tells about the same problem once, again when the findings change, and again after about 24 hours if nobody has fixed it (judged with a margin of 30 minutes, so a cron that started a few seconds early does not skip a day), and it says once when everything is in order again; a notice is counted as sent only when the command succeeded. A failed restore drill is reported to the channel only as a failure with the place to look (`DRILL` and `backup.log`), not with its error text, which can quote a row of the data. `HEARTBEAT_COMMAND` exists for the failure that no script on the host can report, a host that is down or a cron that stopped: a service that expects a ping every day raises the alarm when it does not come, and the check sends the ping only while all is well.

If an off-host copy fails, the dump itself is good, so `STATUS` stays `ok`, `OFFSITE` records the failure, and the run exits non-zero. Because the files hold names and student numbers, an off-host copy should be encrypted before it leaves the host, and the destination has to be a place where such data may be kept; both are the business of the `OFFSITE_COMMAND`, not of the script.

As of 2026-12-13 none of the three commands is set on lab-100-18. `backup-check.sh` runs daily from the crontab but only logs to `cron.log`, since there is no channel yet, so nobody is notified. The backups are on the same disk as the database. They protect against a mistaken delete, a bad migration and a corrupted database, not against losing the host or its disk.

## Restoring

A restore replaces the live database, so it is done by hand and with the application stopped. In the application directory on lab-100-18:

```sh
docker compose stop app
docker compose exec -T db dropdb -U studio agent_studio
docker compose exec -T db createdb -U studio agent_studio
gunzip -c ~/backups/studio-daily/agent-studio-daily-<date>.sql.gz | docker compose exec -T db psql -U studio -d agent_studio -v ON_ERROR_STOP=1 -q
docker compose up -d app
```

If the dump is older than the running code, the application applies the migrations it is missing when it starts. If `.env` was lost with the host, restore it from `env.latest` first. Before dropping anything, take a fresh dump of the database as it is, even a damaged one, so the restore itself can be undone.

## Cron

The three entries in the crontab of `sysadmin` today (the check logs only until a channel is set in `hooks.env`):

```
30 2 * * * /bin/bash /home/sysadmin/agent-studio/scripts/backup.sh >> /home/sysadmin/backups/studio-daily/cron.log 2>&1
0 3 1 * * /bin/bash /home/sysadmin/agent-studio/scripts/restore-drill.sh >> /home/sysadmin/backups/studio-daily/cron.log 2>&1
15 6 * * * /bin/bash /home/sysadmin/agent-studio/scripts/backup-check.sh >> /home/sysadmin/backups/studio-daily/cron.log 2>&1
```

The times keep clear of the other jobs on the host (the Logs Manager prune at about 04:35 and n8n at 05:10). The first run on 2026-12-12 and its drill were made by hand: the dump restored with 20 tables and 13,175 rows, matching the live counts.
