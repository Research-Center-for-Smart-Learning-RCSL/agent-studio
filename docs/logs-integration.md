# Logs integration

Studio shows the OpenAI Logs Manager archive under `/logs`. Logs keeps its own backend, database and capture; Studio only reads and writes through the Logs API. The design record on the Logs side is `docs/decisions/0007-agent-studio-callers.md` in that repository.

## How a request flows

The browser calls `/api/logs/v1/...` on Studio. The route handler in `src/app/api/logs/[...path]/route.ts` checks the Studio session, works out which projects the user may read, and forwards the request to the Logs API with a shared service token and three headers: the user's email, an administrator flag, and the readable `[organization, project]` pairs. The token and the headers never reach the browser. Logs refuses a request whose token is wrong and never falls back to a session cookie.

Which projects are readable follows Studio permissions. A Studio administrator reads everything. Any other user reads the projects they hold a viewer or editor role on. The organization and project selectors in the page header narrow this further through the `studio_org` and `studio_project` query parameters, which the proxy removes before forwarding; a selection can never widen what a user may read. The pure rules are in `src/lib/logs-scope.ts` and are covered by `tests/logs-scope.test.ts`.

Logs matches projects by the organization and project names carried by the captured agent lists, which normally equal the names Studio took from the same registry when the project was added. Renaming a project in Studio changes who can read its older turns until the Logs side learns the new name.

The two can also differ in spelling. The RCSL backend finds a project by its name with case and punctuation ignored, so a caller may use "AI-based Research" for the project Studio holds as "AI_Based Research", and Logs keeps the spelling it captured. Logs then matches by exact name, so selecting the project showed no turns. Studio therefore adds those spellings to the scope: for each project that is let through, it reads Logs' agent list (`/v1/agents`, cached for five minutes) and takes the organization and project that Logs names for the agents Studio keeps in that project, when that spelling differs from Studio's only in case and punctuation, is not the exact name of any Studio project, no other Studio project of the organization has the same name apart from case and punctuation, and Logs files no agent of another Studio project under it. A spelling that fails any test is ignored. An alias grants a whole Logs project, so agents that Studio does not know cannot be told apart and still share the spelling; that is the one way an alias can reach turns beyond the project. Concurrent requests share one read of the list. If the list cannot be read, the last good list stays in use for thirty seconds, or the scope is the Studio names alone when there is none, and `logs_scope_failed` is written to the request log. A member who reads no project does not trigger the lookup. Turns whose agent no list names belong to no project and are visible to administrators only.

A class's results are read with `POST /v1/accounts/usage` (`src/lib/class-usage.ts`). It is the one place Studio does not forward the signed-in person's scope: the scope is the projects of the agents the class was given, from `logsHeadersForProjects`, so a teacher's current role in them does not matter, and an administrator is scoped the same way. The answer is read strictly (`parseUsage`); anything else counts as Logs being unavailable. The Excel download of a class's results (`src/lib/class-export.ts`) goes through the same call and is refused with a 503 when Logs is unavailable.

Analytics and capture status add up every project, so they are administrator-only and ignore the header selection. The proxy forwards state-changing requests only when the `Origin` header matches the site.

## Configuration

Both sides need the same secret, generated with `openssl rand -hex 32`.

On the Logs host, set `STUDIO_SERVICE_TOKEN` in the stack's `.env`. On Studio, set `LOGS_SERVICE_TOKEN` to the same value and `LOGS_API` to the Logs web entry point including its `/api` prefix, for example `http://192.168.100.18:8031/api`. The Logs API itself stays bound to loopback; the web container's nginx forwards `/api/` to it. When either Studio variable is unset the Logs item is hidden from the sidebar and `/logs` explains that Logs is not configured.

## Pages

Conversations and turns have search with highlighting, runtime, robot, status and Taipei date filters, kept in the address so Back returns to the same search. The runtime is a switch (all, physical robot, web) at the head of the filter bar, and every list tags a physical robot's rows with a blue robot tag and a web row with a purple globe tag; the conversation and turn lists also tint a robot's rows light blue. A conversation opens as a window of turns that can grow in both directions, with a shared title, notes, bookmark, and per turn tags, notes and recordings. Speech events, bookmarks, exports and capture status follow the original application. The original application's feedback board is not shown. Logs' own account list is not shown: who may open Logs, and which projects they read, is decided by Studio alone.

Exports are made by the Logs worker and listed on the exports page. An export keeps the requester's scope with the task, so a file never holds turns the requester could not read when asking.
