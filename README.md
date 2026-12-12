# RCSL Agent Studio

Authoring and versioning for RCSL agents, replacing the OpenAI prompt dashboard that is retired on 2026-11-30. Authors edit agents at `studio.rcsl.online`; agent.rcsl.online reads the published version through the runtime API and sends it inline to the Responses API. The design, data model, and the verified import method are in [docs/design.md](docs/design.md).

## Development

```sh
docker compose -f docker-compose.dev.yml up -d     # Postgres on 127.0.0.1:54329
cp .env.example .env.local                          # fill in; DEV_LOGIN=1 enables email-only login
npx drizzle-kit migrate
npm run dev
npm test
```

## Importing from OpenAI

The export runs inside the agent.rcsl.online backend container, which already knows every project's API key:

```sh
docker cp scripts/export_openai_prompts.py kebbi-browser-backend:/tmp/
docker exec -w /app -e PYTHONPATH=/app kebbi-browser-backend \
  python /tmp/export_openai_prompts.py --out /tmp/prompt-export.jsonl
docker cp kebbi-browser-backend:/tmp/prompt-export.jsonl .
DATABASE_URL=... npx tsx scripts/load-export.ts prompt-export.jsonl
```

`scripts/dump-runtime-requests.ts` and `scripts/verify_inline_requests.py` then check that the inline requests reproduce the stored prompts (see docs/design.md, Import). Both import steps are idempotent. Re-running the export appends only versions not yet exported; re-running the load replaces imported versions and never touches versions saved in Studio.

### Catching up one project

Until 2026-11-30 authors can still save versions on platform.openai.com, which Studio does not see. When someone reports a missing version, re-export only that project's agents; versions already exported are skipped, so each agent costs about two small calls. The export file must be owned by root inside the container (`/tmp` is sticky and `fs.protected_regular` blocks appending to another user's file there):

```sh
B=~/agent-studio-ops/export/prompt-export-20261122.jsonl
docker cp $B kebbi-browser-backend:/tmp/prompt-export.jsonl
docker exec kebbi-browser-backend chown 0:0 /tmp/prompt-export.jsonl
IDS=$(docker compose exec -T db psql -U studio -d agent_studio -tA   -c "select id from agents where project_id = '<proj_...>'" | tr -d '' | tr '
' ' ')
docker exec -w /app -e PYTHONPATH=/app kebbi-browser-backend   python /tmp/export_openai_prompts.py --out /tmp/prompt-export.jsonl --only $IDS
docker cp kebbi-browser-backend:/tmp/prompt-export.jsonl $B
docker compose cp $B app:/tmp/prompt-export.jsonl
docker compose exec -T app npx tsx scripts/load-export.ts /tmp/prompt-export.jsonl
```

The load sets the published version to OpenAI's default only for agents that have no versions saved in Studio.

## Deployment

On lab-100-18, with `.env` filled from `.env.example`, always through the preflight check:

```sh
sh scripts/preflight.sh && docker compose up -d --build
```

The compose network's subnet must be pinned with `STUDIO_SUBNET`. Left to Docker, the next subnet it picks on this host is 192.168.64.0/20, which covers the VPN clients and makes the whole host unreachable; that happened on 2026-10-27 (OpenAI-Logs-Manager) and on 2026-11-22 (this stack), and both times the network had to be removed from the BMC console. The preflight script refuses a subnet that overlaps a route, another Docker network, or the VPN range.

The app listens on 192.168.100.18:8040. Nginx Proxy Manager forwards `studio.rcsl.online` to it, with a Let's Encrypt certificate. The Google OAuth client needs `https://studio.rcsl.online/api/auth/callback/google` as an authorized redirect URI. agent.rcsl.online then needs `STUDIO_API` and `STUDIO_RUNTIME_TOKEN` (see `docs/agent-studio.md` in that repository).

## Backup

The database is dumped every day and restored into a throwaway database once a month to check the dump; see `docs/backup.md` for where the files are, how to tell that it works, and how to restore.

## Runtime API

| Method and path | Result |
|---|---|
| `GET /api/runtime/v1/projects/{project_id}/agents` | `{data: [{id, name, default_version, published}]}` for non-archived agents; `published` is false for an agent that has only drafts |
| `GET /api/runtime/v1/agents/{id}[?version=N]` | `{id, name, version, published_version, archived, request}`, where `request` holds the inline Responses API fields |
| `GET /api/runtime/v1/directory` | `{status, msg, data: [{organization_title, organization_id, projects: [{project_title, project_id}]}]}` for active organizations and projects, in the shape of the RCSL `/openai/summary` list |

All of them require `Authorization: Bearer $RUNTIME_TOKEN`.
