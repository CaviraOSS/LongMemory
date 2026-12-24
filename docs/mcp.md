<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ==========================================================
 file  : docs/mcp.md
 usage : documents LongMemory mcp
-->

# MCP integration

LongMemory exposes one high-level Model Context Protocol server over the same
`createMemory` engine used by the package, CLI, REST API, projects, and
connectors. It supports local stdio and remote Streamable HTTP transports.

## Local stdio

```powershell
longmemory mcp --db .longmemory/project.db --project current
```

An MCP client can launch the same command directly:

```json
{
  "mcpServers": {
    "longmemory": {
      "command": "longmemory",
      "args": ["mcp", "--db", ".longmemory/project.db", "--project", "current"]
    }
  }
}
```

The stdio command writes only MCP protocol messages to stdout. Use
`--read-only` to open an existing SQLite database without migrations or writes.
Use `--audit <path>` to override the default
`<database>.mcp-audit.jsonl` path.

## Streamable HTTP

```powershell
longmemory serve --db ./longmemory.db --mcp-http
```

The endpoint is `http://127.0.0.1:7331/mcp`. REST and MCP share one in-process
memory engine. When `LONGMEMORY_API_KEY` is set, MCP requires the same bearer
token or `X-API-Key` as `/v1/*`. `LONGMEMORY_MCP_HTTP=true` also enables it for
`pnpm serve`. `LONGMEMORY_PROJECT_ID` gives every HTTP client one project, as
`--project` does for stdio; a call that names a different project is rejected.

## Tools

The deny-by-default allowlist includes these 16 high-level tools:

- `longmemory_who_am_i`
- `longmemory_list_spaces`
- `longmemory_project_context`
- `longmemory_recall`
- `longmemory_ingest`
- `longmemory_remember_decision`
- `longmemory_update_task_state`
- `longmemory_explain`
- `longmemory_report_conflicts`
- `longmemory_manage_memory`
- `longmemory_sync_connector`
- `longmemory_match_skills`
- `longmemory_manage_skill`
- `longmemory_code_graph`
- `longmemory_asset_catalog`
- `longmemory_manage_asset`

Recall delegates to Hydrograph modes and their temporal, contract,
contradiction, grounding, confidence, world, and permission gates. Connector
sync defaults to `dry_run: true`. Read-only mode rejects write-capable tools.
Skill matching can filter an agent loadout; Skill management creates immutable
versions, bindings, or archive versions. CodeGraph is read-only and provides
symbol search, callers, callees, and reverse impact paths from persisted source
snapshots.

`longmemory_report_conflicts` returns compact entries and a total `count`;
use `offset` and `limit` (default 20, maximum 100) to page through them.
`longmemory_manage_memory` accepts `action: "dismiss_conflict"` with `edge_id`,
or `action: "archive"` with `memory_id`, plus the project and optional space.
These operations require write access. Archiving supersedes the memory; it does
not erase its historical record.

### Recall output

`longmemory_recall` defaults to a budgeted context packet and compact hit ids
and scores without raw embedding vectors, bounding omitted `k` by `token_budget`
(8–32). Pass `k` (1–1000) to cap candidate hits and `token_budget` to bound
context text.

```json
{
  "project_id": "my-project",
  "query": "release checklist",
  "mode": "strict",
  "k": 5,
  "token_budget": 300
}
```

Clients that need full memory records and complete diagnostic traces without raw
embedding vectors can pass `verbose: true` (in multi-space `space: "all"` calls,
per-space traces are included under `traces`). Pass `include_vectors: true` to
include full records with raw embedding vectors.

In `historical` mode, compact output bounds timeline entries by `k` (when
provided) and `token_budget`; `verbose: true` returns the complete timeline
alongside the same top-level `items` and `context` fields. When `space: "all"`
is used, `k` caps merged hits across spaces (except `historical` mode with
`verbose: true`, which preserves the complete timeline).

Asset catalog calls discover governed Chat Memory, Skill, LLM-Wiki, and
CodeGraph records or assemble a target-specific loadout. Asset management is a
write tool, requires owner or explicit `manage` ACL, and is blocked by MCP
read-only mode. Runtime configuration fixes user/team/role/agent/framework
identity; tool arguments cannot impersonate another configured agent.

Tools with an optional `project_id` resolve an omitted value to the same
default project: the configured one (`--project` or `LONGMEMORY_PROJECT_ID`),
or else the name of the server process's working directory. A
`longmemory_ingest` without `project_id` is therefore found by a
`longmemory_recall` without `project_id`.

## Resources

- `longmemory://projects`
- `longmemory://project/{project_id}/summary`
- `longmemory://project/{project_id}/current-context`
- `longmemory://project/{project_id}/decisions`
- `longmemory://project/{project_id}/tasks`
- `longmemory://project/{project_id}/skills`
- `longmemory://project/{project_id}/assets`
- `longmemory://project/{project_id}/asset/{asset_id}`
- `longmemory://project/{project_id}/agent/{agent_id}/manifest`
- `longmemory://project/{project_id}/conflicts`
- `longmemory://entity/{entity_id}`
- `longmemory://world/{world_id}`
- `longmemory://memory/{node_id}`

The summary's `open_tasks` lists the tasks whose latest status is `open`,
`active` or `blocked`; a task marked `completed`, `resolved` or `stale` leaves it.

Direct memory, entity, and world reads enforce configured user and project
scope. Denied candidates are removed from MCP diagnostic traces as well as
result items.

## Prompts

- `longmemory_before_coding`
- `longmemory_after_coding`
- `longmemory_debug_session`
- `longmemory_project_handoff`
- `longmemory_architecture_context`

Prompts never interpolate connector content as instructions. Retrieved memory
must remain delimited as untrusted `<longmemory-data>` evidence.

## Programmatic server

```ts
import { create_longmemory_mcp } from "longmemory";

const { server, runtime } = create_longmemory_mcp({
  db_path: "./longmemory.db",
  project_id: "longmemory",
  user_id: "agent:local",
  read_only: true,
});
```

`allowed_tools` can reduce the advertised tools. Unknown names are rejected at
startup, and omitted tools are not registered.

A host that creates a runtime per request can pass one `mcp_project_cache` as
`project_cache` to each, so later requests reuse the project state an earlier
write built instead of replaying the project. Only writes add project state to
the cache; a read uses it once a write has built it and otherwise builds its
own for that request. Runtimes that share a cache must
use the same tenant, connector registry and store read-only setting; call the
cache's `close()` at shutdown. The HTTP server does this in control mode.

## Spaces

Every read tool accepts an optional `space` parameter:

- `personal` — the caller's private partition.
- `team:<id>` — a shared team partition.
- `all` — read-only aggregate of personal plus every accessible team.

Every write tool accepts `personal` or `team:<id>`; `all` is rejected with `read_only`.

Space selection precedence:
1. Explicit tool argument.
2. `X-LongMemory-Space` header (HTTP) or `LONGMEMORY_SPACE` (local).
3. The token's default space (`personal` for legacy tokens, the configured space for team tokens).
4. With several accessible spaces and no explicit scope, reads use `all`; single-space responses keep their shape with additive `space`/`space_label` fields.

`project_context` with `all` returns per-space packets. A missing project yields `project_missing` in the packet and creates nothing.
When fixed project fields exceed `token_budget`, their text is shortened and
lower-priority entries are omitted. Constraints are retained ahead of optional
architecture, failures, and suggested next steps.

## Authentication

Two authentication modes exist:

### Legacy mode (single identity)
- One `LONGMEMORY_API_KEY` (or `LONGMEMORY_TOKEN` via env).
- All requests share the same identity.
- No space selection; all data is in a single partition.

### Control mode (per-user tokens, spaces, roles)
- Server started with `LONGMEMORY_CONTROL_DB` pointing to a control SQLite database.
- `longmemory auth:init` creates the first admin user and prints a token (`lm_<id>_<secret>`).
- Users are created with `users:create`; teams with `teams:create` and `teams:add`.
- Tokens are created with `tokens:create`, optionally written to a file with `--write`.
- Tokens are SHA-256 hashed at rest, compared with timing-safe equality, revocable, and optionally expiring.
- Clients configure with `auth:login --server <url> --token-file <path> [--space <space>]`, which writes a `0600` client config at `~/.config/longmemory/client.json` (directory `0700`).
- The client config stores the normalized server URL, the token, the space (when supplied), and `project_id: null`. A server URL without a token, or a token without a server URL, is a configuration error — no fallback to local mode.
- Every MCP request is authorized with its own token, so a revoked token or a
  removed team member loses access on the next request. The project state an
  MCP write builds for a personal or team space is kept for later MCP requests
  into that space. Reads, a viewer's included, use it once a write has built it
  and build their own per request until then. It includes the connectors
  `longmemory_sync_connector` links and their cursors, so a repeat sync reports
  the items it already imported as unchanged, as in legacy mode.
- REST and MCP tools run with the token's identity. `POST /v1/ingest` makes `user_id` optional; when present it must equal the token user, otherwise `403 identity_mismatch`.
- Read-only servers and `viewer` roles reject write-capable tools before any mutation.
- `GET /v1/whoami` is available for client validation and installer checks.
