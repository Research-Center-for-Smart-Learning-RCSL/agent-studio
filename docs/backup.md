# Backup and restore

Studio's database holds what cannot be rebuilt from OpenAI: the agents and their versions, the stored project keys, the audit log, and, since the class features, rosters with student numbers and names. It is dumped once a day, and the dump is checked by restoring it. This page says what runs, where the files are, what a failure looks like, and how to restore.

## What runs

`scripts/backup.sh` runs from the cron of the `sysadmin` user on lab-100-18 at 02:30 every day. It writes a plain `pg_dump` of the `agent_studio` database, compressed, to `~/backups/studio-daily/agent-studio-daily-<date>.sql.gz`, and before accepting the file it checks three things: that it is valid gzip, that it ends with the completion marker `pg_dump` writes last, and that it holds as many tables as the database has. A dump cut short by a full disk or a killed process still looks like a file, which is why the checks exist. Next to each dump is a `.counts` file with the number of rows of every table, counted just before and just after the dump.

Dumps older than 14 days are removed, but the newest three are never removed, so a wrong clock cannot empty the directory. The directory is mode 700 and the files 600, because a dump holds names and student numbers.

The dump contains the project keys encrypted with `SECRETS_KEY`, and `SECRETS_KEY` lives in `.env`, not in the database. A restored database without it cannot decrypt a single key, so the script also keeps `.env` as `env.latest` in the same directory (and the version before it as `env.previous`) whenever it changes.

`scripts/restore-drill.sh` restores the newest dump into a throwaway database inside the same PostgreSQL container, compares it with the `.counts` file, and drops it. It fails if the restore reports any error, if a table of the live database is missing, or if a restored row count lies outside the range the live count was in around the dump. A range is used because the audit log and request log grow while the dump runs. It runs from cron on the first of every month at 03:00, and by hand after any change to the backup.

## Telling whether it works

Nobody is notified when a run fails. This was decided on 2026-12-12 and is the weakest part of the setup, so the check has to be made by a person: `scripts/backup.sh status` prints the last result and exits non-zero unless the last run succeeded and is less than 26 hours old, and the files `STATUS` and `DRILL` in the backup directory hold the last result of the daily run and of the drill. `backup.log` keeps the last thousand lines. A failure leaves the previous dumps in place and removes nothing.

The backups are on the same disk as the database. They protect against a mistaken delete, a bad migration and a corrupted database, not against losing the host or its disk. Copying them elsewhere is not done yet; because the files hold personal data it needs encryption and a decision about where they may go.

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

The two entries in the crontab of `sysadmin`:

```
30 2 * * * /bin/bash /home/sysadmin/agent-studio/scripts/backup.sh >> /home/sysadmin/backups/studio-daily/cron.log 2>&1
0 3 1 * * /bin/bash /home/sysadmin/agent-studio/scripts/restore-drill.sh >> /home/sysadmin/backups/studio-daily/cron.log 2>&1
```

The times keep clear of the other jobs on the host (the Logs Manager prune at about 04:35 and n8n at 05:10). The first run on 2026-12-12 and its drill were made by hand: the dump restored with 20 tables and 13,175 rows, matching the live counts.
