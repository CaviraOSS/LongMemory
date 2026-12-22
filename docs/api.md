<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ==========================================================
 file  : docs/api.md
 usage : documents LongMemory api
-->

# Self-hosted API

LongMemory includes a dependency-free HTTP server built on the same `createMemory` engine as the package API and CLI. The server uses SQLite by default and listens on `127.0.0.1:7331`.

## Start the server

```bash
pnpm serve
```

For a built package:

```bash
node dist/server/index.js
```

## Environment

| Variable                                 | Default           | Description                                    |
| ---------------------------------------- | ----------------- | ---------------------------------------------- |
| `LONGMEMORY_DB_PATH`                     | `./longmemory.db` | SQLite database path                           |
| `LONGMEMORY_PORT`                        | `7331`            | HTTP port                                      |
| `LONGMEMORY_API_KEY`                     | unset             | Optional API key for all `/v1/*` routes        |
| `LONGMEMORY_ENABLE_COLD_LOG`             | `false`           | Persist raw events to the cold log             |
| `LONGMEMORY_ENABLE_CONSOLIDATION`        | `false`           | Enable automatic consolidation                 |
| `LONGMEMORY_STRICT_CONFIDENCE_THRESHOLD` | `0.5`             | Strict recall confidence threshold from 0 to 1 |
| `LONGMEMORY_GROUNDING_THRESHOLD`         | `0.6`             | World-grounded recall threshold from 0 to 1    |

`LONGMEMORY_HOST` is also supported and defaults to `127.0.0.1`.

## Responses

Successful responses use one envelope:

```json
{
    "data": {},
    "meta": { "duration_ms": 1.42 }
}
```

Every response also includes a `Server-Timing` header. Errors do not expose stack traces or internal exception details:

```json
{
    "error": {
        "code": "validation_error",
        "message": "mode is required"
    },
    "meta": { "duration_ms": 0.18 }
}
```

JSON request bodies are limited to 1 MiB and must use `Content-Type: application/json`.

## Authentication

When `LONGMEMORY_API_KEY` is set, send the key as either a bearer token or `X-API-Key` header:

```bash
curl http://127.0.0.1:7331/v1/stats \
  -H "Authorization: Bearer $LONGMEMORY_API_KEY"
```

The health endpoint remains unauthenticated so container and hosting health checks can use it.

## Health

```http
GET /health
```

The response reports engine readiness, active store type, and current store statistics.

## Ingest

```http
POST /v1/ingest
Content-Type: application/json
```

```json
{
    "user_id": "u1",
    "text": "I prefer tea",
    "at": 1767225600000,
    "world": "personal",
    "tags": ["preference"]
}
```

The response is the core `IngestResult`, including the immutable node, executable edges, memory diff, and 14-step ingest trace.

## Recall

```http
POST /v1/recall
Content-Type: application/json
```

Recall mode is required and must be one of `strict`, `historical`, `associative`, or `world_grounded`.

Strict recall:

```json
{
    "text": "what do I prefer",
    "mode": "strict",
    "now": 1775001600000,
    "k": 5
}
```

Historical recall uses the same endpoint:

```json
{
    "text": "what did I prefer",
    "mode": "historical",
    "now": 1775001600000,
    "valid_time": 1767225600001
}
```

Without a `permission_context`, recall reads public memories and the default
project: the configured project (`LONGMEMORY_PROJECT_ID`), or else the name of
the server process's working directory. That is the project a
`longmemory_ingest` without `project_id` writes to, so the API finds what agents
store. A `permission_context` replaces this default: recall then reads only the
projects, teams, users and sources it names.

## Project context

```http
POST /v1/project/context
Content-Type: application/json
Authorization: Bearer $LONGMEMORY_API_KEY
```

Returns the same bounded `longmemory.project-context.v1` coding brief as
`longmemory project context`. The requested project must already exist; the
route is read-only and never creates a project hierarchy. The API key fixes the
server identity used for governed asset access, so callers cannot impersonate a
different user through request fields.
Long project summaries and fixed context fields may be shortened or omitted to
fit the requested `token_budget`.

```json
{
    "task": "review the release",
    "project_id": "current",
    "agent": "opencode",
    "framework": "opencode",
    "token_budget": 2048
}
```

## Manage project memory

`POST /v1/project/memory/manage` requires a writable space and an existing
project. Send `{"project_id":"my-project","action":"dismiss_conflict","edge_id":"..."}`
to dismiss a conflict, or `{"project_id":"my-project","action":"archive","memory_id":"..."}`
to archive a memory. Archiving supersedes the memory and preserves its history.
The optional `space` field selects a writable space.

## Explain

```http
GET /v1/explain/:id
```

Returns the memory, incoming and outgoing executable edges, and its in-process ingest trace. A missing memory returns `404 memory_not_found`.

## Worlds and entities

```http
GET /v1/worlds/:id
GET /v1/entities/:id
```

These routes return the public world or entity object and return a clean `404` when the identifier is unknown.

## Timeline

```http
GET /v1/timeline?valid_time=1767225600001&world_id=world%3Apersonal
```

Supported query parameters are `text`, `now`, `valid_time`, `recorded_time`, `world_id`, and `entity_names`. Entity names may be repeated or comma-separated. Use `project_id` to narrow the visible results to memories with that project ID.

Pass `limit` to request only a page of timeline entries. `offset` defaults to zero and is applied after filtering. Both are non-negative integers. With `limit`, you can also filter by the primary memory facet using `sector`:

```http
GET /v1/timeline?project_id=release&sector=semantic&limit=25&offset=50
```

The paginated response contains `timeline.entries` and `page: { limit, offset, total }`, where `total` counts all matching entries. Use `order=reverse` to reverse the normal timeline order or `order=salience` to put higher-salience entries first. If you omit pagination and the summary view, the API returns the complete timeline, temporal views, supersession chains, and trace.

Use `view=summary` to return only `summary: { total, recent, average_salience, sectors }` and space information. `recent` counts entries observed in the trailing 24 hours relative to `now`. The `sectors` array groups entries by recorded UTC hour and primary memory facet. The same project and visibility constraints apply to summaries and pages.

Without any `permission_*` parameter, the timeline reads public memories and the default project, as recall does. Naming any `permission_*` parameter replaces that default.

## Stats

```http
GET /v1/stats
```

Returns store type and counts for nodes, edges, worlds, entities, grounded facts, and working memory, plus cold-log and consolidation status.
The `efficiency` object reports embedding cache hits and estimated tokens omitted
by budget for project context packets and strict/associative recall packets.
Recall counters include session turns filtered by strict recall, separated into
superseded and other quality-gate rejections; permission-denied turns are not
counted. A turn can be counted again on a later recall. These counters cover the
current memory instance's lifetime, are not billing figures, and reset when the
instance restarts. Project context may invoke recall internally, so its savings
and recall savings should not be summed. `archived_session_turns` is instead a
current count of retained superseded session turns and survives restarts.
# Space quotas

`GET /v1/space/quota?space=personal` reports the limits and current usage for one
space. `PUT` to the same URL accepts `{ "memories": 10000, "embeddings": 10000 }`;
each limit is a non-negative integer or `null` for unlimited. Only a personal
space owner or team admin can read or change these settings. The `space` query
parameter can also name `team:<id>`, or the space can be selected with the
`X-LongMemory-Space` header. Quotas require SQLite.

The memory count includes every retained node, including superseded nodes. The
embedding count is the number of retained nodes with a stored semantic vector;
it does not count the separate embedding cache or external API requests. Limits
may be lowered below existing usage, in which case further applicable inserts
are rejected until usage falls or the limit is raised. Writes that exceed a
limit return HTTP 429 with code `quota_exceeded`.

`GET /v1/space/export?space=personal` exports stored provenance and audit records
for a single SQLite space. It has the same owner/admin restriction as quota
administration and applies node permissions to each provenance record. An audit
record is omitted if any affected node is missing or unreadable. Audit records
contain their type, timestamp, and affected node IDs; raw ingest traces are not
included. Connector imports committed after this feature is installed are also
recorded. MCP's separate JSONL tool-operation log is not part of this export.

Use `limit` (1–1000, default 100) to page each stream. Pass `next_node_after` as
`node_after` and `next_audit_after` as `audit_after` in the next request. When a
stream's next cursor is `null`, set `node_done=1` or `audit_done=1` respectively
in subsequent requests to avoid reading that stream again. A page can be empty
after permission filtering and still have a next cursor. Export is a live view,
not a point-in-time snapshot.
