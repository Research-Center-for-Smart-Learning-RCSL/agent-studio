# RCSL Agent Studio design

## Purpose

OpenAI retires `/v1/prompts` and reusable prompt objects on 2026-11-30. agent.rcsl.online (the student runtime, container `kebbi-browser-backend`) currently sends `prompt={"id": "pmpt_..."}` to the Responses API, and the instructions, model, and tool configuration of all 228 agents exist only as those OpenAI prompt objects. After the retirement the Responses API itself remains, but each request must carry the model, instructions, and tools inline.

RCSL Agent Studio replaces the OpenAI prompt dashboard. Authors edit agents in it, every save produces an immutable version, and the runtime reads the published version of an agent from it and sends the content inline. The runtime keeps parsing RCSL control tags (`[ACTION]`, `[FINISH]`, and so on), so student-facing behavior does not change. RCSL Agent Studio is served at `studio.rcsl.online`.

## Scope

The first release covers the full author workflow, not a stopgap:

1. Import of every RCSL prompt, keeping the original `pmpt_` identifier so that existing links, QR codes, and stored settings that reference it keep working.
2. An editor for instructions, model, model settings, and tools, with version history, diffs between versions, restoring an old version, and choosing the published version.
3. Google sign-in and per-organization and per-project permissions.
4. A runtime API that agent.rcsl.online reads, plus the change to agent.rcsl.online that consumes it.

Organizations, projects, and the organization OpenAI API keys stay in the RCSL data API (`192.168.100.18:8887`). RCSL Agent Studio mirrors organization and project names and identifiers from it and never stores the API keys, because the runtime already resolves them.

## Terms

An **agent** is what OpenAI called a prompt: a named configuration belonging to one RCSL project. An **agent version** is one immutable snapshot of that configuration. The **published version** is the version the runtime runs when it does not ask for a specific one; it corresponds to OpenAI's default version. A **draft** is unsaved editor state and never reaches the runtime.

## Architecture

RCSL Agent Studio is a single Next.js application (App Router, TypeScript) with its own PostgreSQL database, deployed as two containers on lab-100-18 and exposed through the existing Nginx Proxy Manager as `studio.rcsl.online`. Server components and route handlers access the database through Drizzle ORM. Authentication uses Auth.js with the Google provider.

The runtime does not depend on the Studio user interface. It calls a small read-only HTTP API with a service token, caches each agent configuration, and keeps serving the last configuration it fetched if Studio is unreachable. A Studio outage therefore blocks editing but not classes in progress.

```
author browser --> studio.rcsl.online (Next.js) --> Postgres (agent_studio)
                                ^
                                | GET /api/runtime/v1/... (service token)
kebbi-browser-backend ----------+----> OpenAI Responses API (inline config)
         |
         +--> RCSL data API (organizations, projects, API keys)
```

## Data model

`organizations` and `projects` mirror RCSL rows by their RCSL identifiers and names. A periodic sync and an admin-triggered sync refresh them; rows that disappear from RCSL are marked inactive rather than deleted, so their agents stay readable.

`agents` holds the identifier, owning project, display name, description, published version number, and archive timestamp. Imported agents keep their `pmpt_` identifier. Agents created in Studio receive an identifier with the prefix `agt_`, which makes the origin visible and avoids colliding with OpenAI identifiers.

`agent_versions` holds one row per version: agent, version number (starting at 1 and contiguous per agent), model, instructions as an ordered JSON list of messages with a role (see Import), tools as JSON, model settings as JSON (reasoning effort, text format and verbosity, temperature, top_p, max output tokens), an optional change note, author, and creation time. Rows are never updated. Saving always inserts a new version; restoring an old version inserts a copy of it as the newest version, so history stays linear.

`secrets` holds MCP server credentials, encrypted with a key from the environment. Administrators can grant a credential for a project, an exact HTTPS MCP server URL and either the `authorization` field or a named header such as `headers.x-api-key`. A tool configuration can reference the credential with `{{secret:NAME}}` in that field. Studio resolves authorized references when serving runtime configuration. Instructions, model settings and other tool fields preserve their literal text.

`users` holds the Google email, display name, and an admin flag. `memberships` grants a user a role on one organization or one project; an organization role applies to all of its projects. Roles are `viewer` (read agents and history) and `editor` (also save, publish, archive). Admins manage memberships, secrets, and syncs, and can see everything. The initial admins come from an environment variable.

An organization can also have managers: a membership with the `manager` role, which exists only on a whole organization. A manager has an editor's rights in every project of the organization and may open the admin area for that organization only. There they add, change and remove the organization's members (including other managers, but not themselves, so a manager cannot lock themselves out or raise their own role), and set, delete and grant the credentials the organization owns (`secrets.organization_id`); a manager can grant a credential only to projects of its own organization (admins are not held to that). Credential names are one namespace shared by all organizations, so a name already used elsewhere is refused. They see only the organization's members, credentials and audit events (those about its agents, memberships and credentials). Everything else stays with admins: the admin flag, deleting accounts, the RCSL sync, global credentials (no owner) and the audit events of the whole system. The rules are in `src/lib/org-admin.ts` and are enforced in the server actions, not only in the page.

The grant form on the members tab takes one or several emails (typed or pasted, separated by commas, spaces or line breaks), a scope and a role. The scope is either whole organizations, with any number of organizations selected, or specific projects of a single organization, with any number of its projects selected. This matches how grants are actually made, judged from the audit log: one person added to several organizations, or several people added to one. The manager role is offered only with whole organizations. Before submitting, the form lists what the grant would do to people who already hold something: a role that would be lowered (warning), a grant that changes nothing, or a project grant that adds nothing because the organization role already covers it (`grantEffect`, a person's effective role in a project being the higher of the organization role and the project role). `addMembershipsAction` writes one membership per person and target (at most 200) in a single transaction, so a grant lands entirely or not at all. A grant that would not change a role is skipped, and each written grant records a `membership.set` audit event that includes `previousRole` (null for a new one), so a lowered role can be restored from the log. An organization manager may use it only for organizations they manage, and every selected project must belong to the chosen organization (`projectsOutsideOrganization`), checked inside the transaction under a row lock so a sync that moves a project cannot slip in between the check and the write.

Each sign-in is recorded in `login_events` with the address the reverse proxy saw (`X-Real-IP`, which Nginx Proxy Manager sets to the peer address, so a client going through it cannot choose it; the last `X-Forwarded-For` entry is only a fallback; the application port is also open on the LAN, where a caller can set these headers, so the address is trustworthy only for sign-ins that came through the proxy). The address is placed by a background request to ipwho.is, which is free, uses HTTPS and needs no key; the result (country, region, city, provider) is stored on the row, so the admin page never depends on the service and an address that signed in within the last 30 days is not looked up again. The lookup sends the user's IP address to a third party, and city-level results are approximate (the place of the network provider, not of the person; anycast addresses can be far off). Private and loopback addresses are not sent and are shown as the internal network. Rows older than 90 days are deleted on the next sign-in, and deleting a user deletes their rows. A failed lookup or insert never blocks a sign-in. Only administrators receive these rows: the members tab shows each person's latest sign-in with address and place, and a History link expands the person's latest 20.

`audit_events` records saves, publishes, archives, membership changes, and secret changes with actor and time.

## Runtime API

All runtime endpoints require `Authorization: Bearer <service token>` and are read-only.

| Method and path | Result |
|---|---|
| `GET /api/runtime/v1/projects/{rcsl_project_id}/agents` | Non-archived agents of the project: id, name, published version |
| `GET /api/runtime/v1/agents/{id}` | Published version, project and organization metadata, ordered role-tagged `messages`, and inline Responses fields in `request` |
| `GET /api/runtime/v1/agents/{id}?version=N` | The given version, same shape |

The list endpoint replaces `GET /openai/prompts/<project_id>` on the RCSL data API. Its rows keep the fields agent.rcsl.online already reads (`id`, `name`, `default_version`) so the selector code changes minimally.

## Settings check

An editor can try a draft's model and settings against OpenAI with the "測試這組設定" button on the model tab, and publishing runs the same check once afterwards. Studio holds no OpenAI keys, so the server action `checkSettingsAction` asks the chat backend (`POST /api/studio/check-settings`, authenticated with `RUNTIME_TOKEN`), which sends one tiny request with the project's key; the backend's `docs/agent-studio.md` describes what is sent. Only `model`, `reasoning`, `text`, `temperature`, `top_p` and `truncation` leave Studio, never instructions or tools. The result has three states: accepted, refused (with OpenAI's own message), and unavailable (backend down, wrong token, unknown project or OpenAI unreachable), and only a refusal says anything about the settings. After publishing, a refusal is shown as a warning and nothing is rolled back, so a backend outage can never stop a publish. The button and the check are hidden when `BACKEND_API` is not set. The reason it exists: on 2026-11-30 three published agents moved to `gpt-6-luna` kept `top_p` 1, which that model rejects, and every chat with them failed until a probe found the cause.

## Model limits

OpenAI does not publish which values each model accepts, and a model can refuse a setting that another takes: on 2026-11-30 `gpt-6-luna` rejected `top_p` 1 and every chat with three agents failed. Each preset model can therefore carry `limits` (a nullable JSON column of `model_presets`). `temperature` and `top_p` are `{min, max}` ranges, `reasoning_effort` and `verbosity` are lists of accepted values, and `null` for any of the four means the model takes nothing beyond what is always accepted. A missing key means the setting has not been measured and nothing is enforced. A model without limits, including every model typed by hand, behaves as before.

Measurement on 2026-11-30 showed that for the GPT-6 models the sampling settings depend on the reasoning effort. `gpt-6-luna` and `gpt-6.1-terra` take any `temperature` (0 to 2) and `top_p` (0 to 1) only when `reasoning.effort` is `none`; with any other effort, or none set, they accept `temperature` 1 and `top_p` 0 or 0.98 only. `gpt-6.2-sol` and `gpt-6.2-astra` have no `none` effort and never accept more than `temperature` 1 and `top_p` 0 or 1. Two further keys describe this: `sampling_efforts` lists the efforts that free the sampling settings, and `always` lists the values accepted whatever the effort (the defaults). A setting that equals one of the `always` values is never flagged, so an agent that already runs with a default keeps working untouched.

The values are measured, not assumed. `scripts/probe-model-limits.py` runs inside the backend container and drives the backend's settings check (`POST /api/studio/check-settings`), so the project key and the runtime token never leave the server. For each model it finds the accepted efforts and verbosity values, tests a grid of `temperature` and `top_p` values under every accepted effort and with none set, derives `always` and `sampling_efforts` from the differences, and bisects the edge of each range to 0.01. Only a 400, 404 or 422 answer counts as a rejection; any other failure is retried and then stops the run, so a rate limit cannot be recorded as a model limit. Each mode is tested with the other settings at their defaults, so a rule that combines settings in another way is not captured. The administrator can correct the values in the admin page, on the models tab.

The editor uses the limits in four ways. A numeric field gets the allowed range under it, which its input enforces when the field is left. A setting the model never takes beyond its defaults, and one that depends on the effort, say exactly what can be entered: the range under the efforts that free it and the `always` values otherwise (for `gpt-6-luna` with another effort, `temperature` 1 and `top_p` 0 or 0.98). The input's own bounds follow the accepted values, so `temperature` 0.5 typed under a locked effort moves to 1. The field is disabled only when nothing at all is accepted. The dropdowns of reasoning effort and verbosity list only the accepted values. Choosing another model, or another reasoning effort, carries the current settings across the new limits: a rejected setting is removed and a number outside the range moves to the nearest bound, with a message saying what changed. A value that was saved earlier and now breaks the limits stays visible with a red message, and saving is blocked until it is fixed or cleared. The server checks the same limits in `saveVersionAction`, so a crafted request cannot save an unacceptable value; publishing an older version is not checked, so rolling back always works. `max_output_tokens` is not part of the limits because the settings check cannot vary it; the editor only enforces OpenAI's documented minimum of 16, which was not measured here.

## Model prices

Each preset model can carry a `price` (a nullable JSON column of `model_presets`): the standard short-context input and output price in US dollars per million tokens, with the day an administrator last confirmed it. The editor shows it beside the model name in the dropdown (for example `$0.10 / $0.50`) and links to OpenAI's pricing page under the model field, because the single figure leaves out Fast and Batch rates, cache pricing and the higher rate for prompts above 272K tokens.

OpenAI has no pricing API. The model list endpoint returns only an id, a creation time, an owner and a shutdown date, and the usage endpoints report an organization's own spend. The pricing page is also published as markdown (`https://developers.openai.com/api/docs/pricing.md`), so the models tab of the admin page has an "Update prices from OpenAI" button that fetches it on the server (`fetchModelPricesAction`) and fills the rows. It saves nothing: the administrator reads the filled prices and presses Save, which keeps a changed page from overwriting prices unseen. `parseStandardPrices` reads only the first table under the "Standard pricing data" heading and finds the columns by name, because the same models repeat under batch, flex and fast pricing and the page has no version stamp. A model the table does not list, or lists in another format, is reported as not found and keeps its price; a missing heading or renamed columns is an error that says the page layout may have changed. The English page is fetched because its table names do not change with the reader's language. Prices can also be typed by hand, which is the way to price a model the page does not list.

## Upgrading Studio and the application

When upgrading the two services, first deploy the agent.rcsl.online backend that understands ordered Studio messages. Then apply the Studio migration and start the new Studio version. Before routing agent traffic to the new Studio instance, open **Admin / Credentials** and review **Published versions that need MCP credential grants**. For each trusted existing reference, grant the credential for its project, HTTPS MCP server URL and credential field. Existing encrypted values stay in place. The new runtime returns 422 for any unresolved or unauthorized credential reference.

## Changes to agent.rcsl.online

`get_prompts` reads the project list from Studio instead of RCSL. The chat path fetches the agent configuration from Studio (cached for a short time per agent and version, with the last good copy kept on failure) and sends `model`, `instructions`, `tools`, and the settings inline instead of `prompt`. The local function tools that the runtime executes (`upload_image`, `database_operation`, `set_timeout`, `workspace_*`, and the send_email MCP server) continue to be merged as they are today. Tool discovery through the throwaway `responses.create` call, the prompt refresh endpoint, and the refresh records become unnecessary and are removed once the new path is in production.

## Import

OpenAI documents no export for prompt objects. The import uses the same mechanism as the existing tool discovery: one unstored `responses.create` call with `prompt={"id", "version"}`, `max_output_tokens=16`, and `tool_choice="none"`, using the owning organization's API key. The Response object echoes the effective model, instructions, tools, and settings of that prompt version. Each version from 1 to the default version is imported, so authors keep their history.

This was verified on 2026-11-22 against two prompts (`Agent designed for Quick Test`, versions 10 and 1, and `Test Files and Function`, version 6):

- `instructions` comes back as a list of message items, not a string. Recent versions hold one `developer` message, older ones a `system` message, followed by an empty `user` message that the importer drops. The full text is present (12,642 characters for version 10). Studio therefore stores instructions as an ordered list of messages with a role, and the editor presents the common single-message case as one text area.
- The runtime sends role-tagged messages through the Responses API `input` list in their original order, with a single plain developer message carried in `instructions`. The Studio response retains the old flattened text field for clients that read that field and emits structured messages separately. Supported image and file message parts remain in their original messages.
- Sending the exported configuration inline reproduced the stored prompt exactly: 14,571 input tokens in both cases for version 10, once the tool fields the API rejects as request parameters were removed (image_generation `n`, and fields whose value is null).
- `prompt.version` confirms which version answered, and explicitly requested old versions resolve, so history can be imported.
- `model`, `reasoning` (effort, summary, and further fields), `text` (format, verbosity), `temperature`, and `top_p` reflect the prompt version.
- `max_output_tokens` reflects the import request itself, so the prompt's own value, if any, cannot be recovered.
- `tools` includes types the installed Python SDK does not model (`programmatic_tool_calling`), so the importer reads the raw JSON body instead of the SDK objects to avoid losing fields.

Hosted shell tools are the one place where the echo is not the stored configuration. The prompt's `container_auto` environment comes back as a `container_reference` to the container OpenAI created for the probe, which expires about 20 minutes later and is then rejected ("Container is expired"). The exporter therefore reads that container right after each probe and rebuilds the spec: `memory_limit` and `network_policy` from the container object, and `file_ids` from the attached files, whose paths have the form `/mnt/data/<file id>-<file name>`. Skills attached to the environment appear neither in the echo nor in the container, so they cannot be recovered automatically. Among published versions only `AI家教老師 - 幫助你完成作業` uses them; adding its two project skills (`show-opening-image`, `file-understanding`) as `skill_reference` entries reproduced the stored prompt's 2,636 input tokens exactly, so that agent needs one manual version in Studio after import.

During the original migration, `scripts/verify_inline_requests.py` checked all 224 published versions and found 214 exact token-count matches. Seven multi-message agents lost 3 or 4 tokens with the original flattened format, the tutor agent lacked its skills, and two agents used retired models. The verifier now sends role-tagged input for multi-message configurations. Streaming responses sometimes report zero input tokens, so the verifier prefers a non-streaming call.

MCP authorization is not echoed. An administrator needs to add the matching credential grant and reference after import. One of the 228 RCSL rows declares an MCP tool.

Each call is billed for the whole prompt as input (about 14,600 input tokens for the largest sample), so importing every version of every agent costs roughly the number of versions times the average prompt length. The import is idempotent per agent and version, and must finish before 2026-11-30 while the prompt objects still resolve.

## Skill management

Hosted shell skills are managed from the Skills field of the shell tool settings in the agent editor. The "Manage Skills" dialog uploads a skill ZIP, uploads further versions of an existing skill, switches the default version, shows the files and SKILL.md of a version, downloads a version, and deletes a version or a whole skill. It also offers a sample package, which `exampleSkillZip()` builds in the browser. Anyone with the editor role in the project can do all of these, because the project's OpenAI key is shared by every agent in the project and Studio is the only place that holds it. Changes are refused for archived or disabled agents and projects, and every state-changing route checks that the request comes from the Studio origin.

A ZIP is checked twice with the same code (`src/lib/skill-package.ts`): in the browser before upload, so mistakes are explained immediately, and again on the server, which is what counts. The rules follow the Agent Skills format: a single top-level folder, exactly one SKILL.md directly inside it, a front matter `name` that is lowercase letters, digits and hyphens (at most 64 characters) and equals the folder name, a `description` of at most 1024 characters, no path traversal, and the OpenAI limits of 50 MB per ZIP, 500 files and 25 MB per file. Sizes are read from the archive directory, so an oversized or hostile archive is refused without being inflated. `__MACOSX` and `.DS_Store` entries are rejected with an instruction to repack instead of being silently removed.

The server calls the OpenAI Skills API with the project's key (`src/lib/openai-skills.ts`). A new version can be unreadable for a short time after it is created, so the upload waits for it before offering to make it the default, and a default switch is a separate call that is made only once the version is readable. The content viewer and the download fetch the version archive from OpenAI, after a metadata call that proves the skill belongs to the project, because the archive endpoints are not documented to return the project header. The default version cannot be deleted, so deleting it requires choosing another default first. Uploads count against the same hourly limits as other tool files (30 per user and 100 per project, recorded as `skills.upload` audit events); the other actions are audited as `skills.default`, `skills.delete` and `skills.delete_version`.

An agent may follow the skill's default version, which is the behaviour when the `version` field of the `skill_reference` is absent, or pin a number or `latest`. The selector under the Skills field writes that field, and the dialog lists which agents use each skill and version by searching the tool configuration of published and latest agent versions, so the warning before a delete names the agents that would break.

## Copying agents and cleaning up skills

Copying an agent creates a new agent whose v1 is the chosen saved version, and publishes it at once. Within one project the copy keeps every tool exactly as it is. Files, vector stores and skills are resources of the OpenAI account behind a project, and a Studio project ID is the OpenAI project ID, so another project, in the same organization or not, cannot use them. A cross-project copy therefore removes the `file_ids` of code interpreter and shell tools, drops file search tools together with their vector stores, removes skill references (inline skills are kept), replaces container IDs with an automatic container, removes uploaded file parts of the instructions that have no URL or data of their own, and removes the recorded attachment names. OpenAI does not return the bytes of uploaded files, which rules out copying them across, so the copy cannot be completed automatically. The dialog lists everything that was removed, and the same list is stored in the `agent.copy` audit event. A tool that needs an MCP credential still fails the copy when the credential is not granted to the target project, which is intended.

Skills belong to the project and are shared by every agent that attaches them, including copies made in the same project, so archiving an agent does not delete them. Archiving offers to delete the skills that no other agent attaches, archived agents counting as users because they can be restored, and an unchecked box archives without deleting. The agent is archived first and the skills are deleted afterwards, so a failed archive never costs the agent its skills; the guarded delete is the one skill change allowed on an archived agent. The skills dialog also marks skills that no agent attaches and offers to delete them in one step; a skill added to the open editor but not yet saved is left out of that list. Both flows send a guard with the delete request (`guard=exclusive` or `guard=unused`) and the server refuses with 409 when an agent attached the skill in the meantime. Only the published and the newest version of each agent count as references, so older versions that still name a deleted skill fail only if someone runs them.

## Deployment

Authors can upload files from the tool settings for Code Interpreter, Hosted Shell, and File Search. File Search creates and indexes a separate vector store for each batch. Existing store references stay in the draft, and previously saved versions keep their original stores. The author applies the tool changes and saves or publishes the agent version to attach the files. Studio shows filenames and sends only the provider IDs at runtime.

Run `node scripts/discover-tool-file-projects.mjs` in a server environment with the RCSL registry credentials. It reports how many projects OpenAI verified and emits a JSON object of project IDs and credential fingerprints for the `STUDIO_FILE_KEY_FINGERPRINTS` server variable. Rerun discovery when the registry keys rotate. For a project outside the RCSL registry, `STUDIO_FILE_UPLOAD_KEYS` accepts a JSON object keyed by project ID. Use credentials scoped to that project with Files and Vector Stores access.

The image is built with Next.js standalone output. A compose file on lab-100-18 runs the application and a PostgreSQL 16 container on a private network; only the application port (8040) is published to the host for Nginx Proxy Manager. A proxy host for `studio.rcsl.online` with a Let's Encrypt certificate is added in Nginx Proxy Manager, since the wildcard DNS record already resolves the name to the server.

## Schedule risk

The full release has eight days before the retirement. The import and the runtime change are the only parts that cannot slip past 2026-11-30, so they are built and verified first; the editor, diffs, and permissions follow in the same release but could ship a few days later without affecting students, because the runtime only needs the imported data and the runtime API.
