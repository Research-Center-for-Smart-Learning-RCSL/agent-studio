# Request logging

Studio writes one JSON object per line to the container's output, so `docker logs agent-studio-app-1` can be filtered with grep or jq. The code is `src/lib/request-log.ts`, `src/instrumentation.ts` and the wrapper on the runtime routes. None of these JSON lines holds a token, a key, a cookie, a query string or the values of a failed database query. Output that Next.js writes itself is not covered; see Database errors.

## Events

`request` is written for each call of the runtime API (`/api/runtime/v1/...`), the machine-facing routes the backend reads agents through. Fields: `ts`, `route` (`runtime.project_agents` or `runtime.agent`), `method`, `status`, `ms`, `project_id` or `agent_id` when the path has one (an id that does not match `[A-Za-z0-9_-]{1,100}` is logged as `invalid`), and `reason` when the handler threw. Calls rejected with 401 are the only ones anyone can send in volume without credentials, so at most one such line is written per 10 seconds, with `skipped_rejections` counting those left out since the previous one. A throwing handler is logged with status 500 and the error is rethrown for Next to handle.

`request_error` is written by the `onRequestError` hook for every error Next catches, whether in a page render, a route handler or a server action. Fields: `route` (the route file path), `kind` (`render`, `route`, `action` or `proxy`), `method`, `path` without its query string, `message` (one line, 200 characters at most) and `digest`.

`action_failed` is written when a server action returns an error to the browser. `action` names the action, `kind` is `forbidden`, `validation` or `error`, with a one-line `message` for the last two. These are mostly expected refusals such as a duplicate credential name, so read them as a trail of what users ran into, not as faults.

`logs_usage_failed` is written when the recent-use line of an agent page could not be read from Logs. `reason` is `http` (with the `status` Logs answered, for example 401 after a wrong service token), `unexpected_body`, a JavaScript error name such as `TimeoutError` (Logs did not answer within 3 seconds), or `scope_too_large`. The page itself is unaffected; only the line is left out.

`logs_scope_failed` is written when Studio could not read Logs' agent list to find other spellings of a project name (see `docs/logs-integration.md`). `reason` is `http <status>`, `unexpected_body`, or the error message of a failed call such as a timeout. Logs pages keep working with Studio's own project names, so a project whose name Logs spells differently shows no turns while this happens; it is retried after 30 seconds.

`google_sub_failed` is written when the Google account ID of a signed-in user could not be stored (`src/lib/google-account.ts`). `message` is `database query failed (<SQLSTATE>)`, never the value. SQLSTATE `23505` means another user row already holds that ID, for example because the person's Google account changed its email, and the sign-in itself still succeeded. The line does not name the user.

Pages and static assets are not logged as requests; only their errors are, through `request_error`.

## Database errors

Drizzle puts the SQL text and the parameter values into the message of a failed query, and PostgreSQL messages quote the offending value, so a database error is logged as `database query failed (<SQLSTATE>)` and nothing else. The five-character SQLSTATE, for example `23505` for a unique violation, is read from the error or its cause. Look up the failing statement in the application code or the database's own log. Two paths are outside this guarantee. The message that a failed server action returns to the browser is separate. And Next.js prints uncaught server errors to stderr itself: in `next dev` that output contains the failed SQL and its parameter values, and the dev access log prints full URLs with their query strings. Whether `next start` in the container does the same was not tested, because the production log had no database error to look at, so treat `docker logs ... 2>&1` as possibly holding such text and filter on the JSON lines (`grep '^{'`) when sharing it.

## Recent-use line

The agent page shows the last seven days of the agent's turns, read from Logs (`fetchAgentUsage`). The line streams in after the page, so a slow Logs never delays the editor; the answer is kept for 30 seconds per user and agent, and a failure for 10 seconds. A non-administrator is narrowed to the agent's own project. Logs attributes a turn to a project only through the agent lists it captured, so a non-administrator may not be shown turns of a new agent or of a renamed project; for them a count of zero is left out instead of being reported as no use. When Logs returns a full page of 200 turns the count reads "at least" and the failure, latency and last-use figures cover only those newest 200.

## Request log page

Administrators can read the same lines in the browser: Admin, "Request log" tab. The tab is shown to system administrators only, because the rows carry caller addresses and key fingerprints, and the endpoint behind it (`/api/admin/request-logs`) answers 403 to anyone else. It filters by source, time range, event, failures only and free text (route, agent, project, reason, address, key fingerprint), pages 100 rows at a time and can refresh itself every 10 seconds, which it does only while the tab is on screen and the list has not been paged beyond its first page. Failures are rows with a status of 400 or more and the events `request_error`, `action_failed` and `logs_usage_failed`.

Rows live in the `request_logs` table, with two sources. Studio's own lines are stored by a writer that `instrumentation.ts` installs when the server starts: `logEvent` hands each line to it, it writes them in batches every two seconds, and a request never waits for the database. When a write fails, that batch is lost (the line is still on stdout) and one `request_log_store_failed` line is printed per minute. The backend's `device_request` lines arrive from the backend, which posts them in batches to `POST /api/runtime/v1/device-log` with the runtime token. That endpoint is not wrapped in `loggedRoute`, so arriving batches add no lines of their own, it accepts at most 256 KB and 200 events per call, and it keeps only fields of the expected shape (a route name, a status, ids, an eight-character fingerprint, IP addresses, a short user agent). A timestamp older than a day, or more than five minutes ahead of the receive time, is replaced by the receive time. The `reason` (200 characters) and `ua` (120) fields are still free text from the token holder, which is the backend and already holds every agent's configuration, so only their length is bounded. The backend sends at most one 401 per 10 seconds per worker, with the number it skipped in `skipped_rejections`, so an unauthenticated flood cannot push real history out of the table.

Every insert, from either source, may delete rows older than 30 days, and beyond 500,000 rows the oldest, at most once an hour, so the table is trimmed even when only the backend is writing. Log writes and the page use a separate pool of three connections with a 3 second connect and a 10 second statement timeout, and the writer keeps one write in flight, so a database that hangs costs the log a few connections for a few seconds and never the application's own. Text is stripped of NUL characters and unpaired surrogates before it is stored, because PostgreSQL rejects both and one such value would fail a whole batch. The stored rows are what a restart of the container does not discard, unlike the `docker logs` output described below.

## Retention

`docker-compose.yml` caps each container's output at 5 files of 10 MB. The cap applies when a container is created, and a deployment recreates the containers, which also discards the previous output. For history that outlives a deployment, the output has to be collected elsewhere.

## Examples

```sh
docker logs --since 1h agent-studio-app-1 2>&1 | grep '"event":"request"' | jq -c 'select(.status >= 400)'
docker logs agent-studio-app-1 2>&1 | grep '"event":"request_error"'
```
