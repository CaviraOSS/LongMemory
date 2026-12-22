# LongMemory Independent Code Audit

**Date:** 2026-12-22  
**Target:** On-disk working tree at `/run/media/nullure/New Volume/Documents/GitHub/longmemory` (includes uncommitted work present at audit time)  
**Scope:** Entire repository — TypeScript core, SQLite/control persistence, connectors, embeddings, MCP server, HTTP server, CLI, control plane, dashboard, integrations, Python SDK, VS Code extension, benchmarks, tools, tests and CI workflows.  
**Constraint:** Read-only audit. No existing source code was modified. This document is the only repository change.

---

## 1. Executive Summary

The audit combined five independent specialist reviews (architecture, security, correctness, performance, testing) with a second independent verification pass over every reported finding. The raw reviews produced **90 findings**; after source verification, **87 are CONFIRMED**, **3 are PROBABLE** (no finding was rejected in full, but several specific claims were refuted or corrected), and overlapping findings were consolidated into **71 unique actionable findings**.

### Verified severity distribution (deduplicated)

| Severity | Consolidated findings |
|---|---:|
| Critical | 1 |
| High | 15 |
| Medium | 33 |
| Low | 21 |
| Info | 1 |
| **Total** | **71** |

### Raw reviewer findings vs verification outcome

| Metric | Count |
|---|---:|
| Raw findings | 90 |
| CONFIRMED | 87 |
| PROBABLE | 3 |
| Wholly rejected | 0 |
| Original Critical | 4 (3 reduced to High; 1 retained) |
| Verified Critical | 1 |
| Original High | 28 |
| Verified High | 19 |
| Original Medium | 39 |
| Verified Medium | 40 |
| Original Low | 18 |
| Verified Low | 29 |
| Verified Info | 1 |

### Dominant risks

1. **CI provides false confidence.** The Critical finding is that no workflow ever runs the main test suite. `ci.yml` runs only `release:check`, whose only test invocation is one integration test pair; `pnpm test`, `test:tools`, host tests, dashboard tests, `bench:check`, SDK/extension/n8n tests and coverage are all unreachable. A green CI run says almost nothing about authorization, recall gates, persistence or connectors.
2. **Authorization is re-implemented per entry point and has drifted.** MCP recall/explain, REST recall/timeline/explain/worlds/stats, CLI and project-context loadout each assemble permission context independently. This produces both over-grants (asset ACL bypasses, skill ACL bypass, caller-supplied agent/task/framework identity) and under-grants (team- and source-scoped memories unrecallable from MCP).
3. **Two exposed trust boundaries are unsafe under realistic deployments.** Connector fetches have no SSRF guard and can forward credentials; `sync_connector` can reuse server-process cloud tokens. The dashboard proxy injects the server API key without caller authentication and runs its compatibility layer before the path allowlist.
4. **Data-integrity defects affect grounded recall, supersession, consolidation and connector sync.** `grounds` edges use node IDs where grounded recall expects fact references; supersession writes recorded time into `valid_to`; consolidation derives IDs from `ctx.now` and commits nodes to the wrong world; document listing ignores cursors and can synthesize false deletions.
5. **Several hot paths scale linearly or quadratically with corpus size.** Recall copies and scores the entire active graph before applying `k`; REST recall returns full records, vectors and all rejected trace candidates without a default `k`; connector sync clones and writes the whole cursor per item and runs an O(E) explain per node; timeline/stats build and sort the full graph even when pagination or summaries are requested.
6. **Security-sensitive behavior lacks regression tests.** Migrations, connector path guards, recall mode gates, consolidation orchestration, audit-file persistence, integrity checks, rate limiting/CORS, HTTP error paths, dashboard compatibility routes and shutdown behavior are untested or only indirectly covered.

---

## 2. Method and Verification Protocol

### Phase 1 — Independent reviews

Five specialist reviewers ran concurrently with isolated contexts and no sharing of findings:

- `review-architecture` — layering, module boundaries, domain model, authorization placement, persistence, extensibility, error handling, configuration, dead code, release topology.
- `review-security` — authentication, authorization, injection, path traversal, SSRF, Host/Origin, DoS, secrets/logging, crypto, supply chain, agent trust boundaries.
- `review-correctness` — logic errors, edge cases, null handling, concurrency, persistence/reload parity, temporal semantics, graph/recall invariants, consolidation, parsing, API/CLI contracts, connectors.
- `review-performance` — algorithmic complexity, SQLite queries/indexes, memory, event-loop blocking, concurrency, startup/ingest cost, payload size, benchmark integrity.
- `review-testing` — coverage of risky code, test quality, isolation/flakiness, mocking, negative cases, integration coverage, CI behavior, testability.

All five reviews were static, read-only source analysis. No reviewer modified repository files.

### Phase 2 — Independent verification

Five independent `review-verifier` instances were dispatched in parallel. Each re-opened every cited source file and re-traced the relevant execution paths without trusting the original reviewer. Verification produced one disposition per original finding:

- **CONFIRMED** — defect verified against current source.
- **PROBABLE** — underlying gap verified, but part of the original trigger or impact was inaccurate or not demonstrable statically.
- **UNVERIFIED** — cannot be established from source.
- **REJECTED** — false positive.

Findings were then deduplicated across reports and by root cause. Every original finding ID remains traceable through the **Sources** field of its consolidated finding.

### Line-number and working-tree note

References and line numbers reflect the on-disk working tree at audit time, including uncommitted changes. They will drift as code changes; use function/symbol names alongside line ranges when navigating.

---

## 3. Review Coverage and Limitations

### Covered areas

- **Core:** graph, ingestion engine and transactions, recall modes/gates/rerank, consolidation, reflection/procedure builders, temporal/supersession handlers, entity resolver, world graph, grounding/worlddb, project memory/assets/skills/context, hashing, embeddings stack.
- **Persistence:** SQLite schema/migrations/integrity/queries/store, embedding cache, quotas, connector sync cursor tables, audit/sketch logs, control DB, space catalog.
- **Interfaces:** HTTP server/app/config/middleware/routes, MCP server/tools/resources/prompts/transports/security/audit, CLI context/config/commands/output, dashboard API proxy and compatibility routes.
- **Connectors:** filesystem/document extraction, web/RSS/Atom/sitemap, REST, GitHub, cloud transports, registry, adapter, connector ingestion.
- **Adjacent deliverables:** tests (`src/**/*.test.ts`, dashboard tests, tools tests, host integration tests), benchmarks, GitHub Actions workflows, package manifests, Python SDK, VS Code extension, n8n node, docs/manifests for version drift.
- **Security surfaces:** auth token handling, permission helpers, asset ACL evaluation, project context, secrets/permissions, SSRF, path guards, supply-chain audit framing.

### Limitations

- **Static analysis only.** No tests, benchmarks, servers, exploit probes or `pnpm audit` were executed during verification (verifier agents had no shell execution). Performance findings are cost-model analysis from source, not measured profiles. Findings are nevertheless tied to exact code paths.
- **No live exploitation.** SSRF, ACL bypasses and authentication gaps were confirmed by data-flow reading, not exercised against a running service.
- **Unverified subclaims:** the SDK DNS-rebinding half of SEC-14 was not tested against SDK behavior; COR-15 and PERF-20 are classified PROBABLE because part of the reported trigger/claim was refuted; TEST-13 is PROBABLE for the same reason.
- **Working tree is dirty by design.** Uncommitted changes present at audit time were treated as part of the review target.
- **Line references may age.** They are accurate for the audited snapshot.

---

## 4. Findings Requiring Correction or Rejection

The following claims from the initial reports were **rejected, corrected or materially narrowed** during verification. The underlying findings remain valid unless noted.

| Original ID | Original claim | Correction after source verification |
|---|---|---|
| ARCH-3 | Authorization errors map to HTTP 500 broadly; High | Real string-based classification, but HTTP-500 impact is narrower (concrete REST impact in `manage_project_memory`); MCP tool errors stay in tool replies. Downgraded to **Medium**. |
| ARCH-4 | REST ingest contract override is a High-severity policy bypass | Contract can override fields including `source_permission`, but spaces are separate SQLite partitions and default contract is already public; no cross-tenant boundary crossed. Downgraded to **Medium**. |
| ARCH-7 | Core singleton import can fail on minimal installs missing PDF/cloud SDKs | Unsupported: `pdf-parse`, `mammoth`, AWS SDK are regular dependencies and cloud transports use HTTP. The layer inversion/eager load is real; downgraded to **Low**. |
| ARCH-9 | Duplicate MCP tool map causes a live mismatch | Both lists currently have the same 16 entries; maintenance hazard only. Downgraded to **Low**. |
| ARCH-10 | Control DB one-shot schema is a live Medium risk | Only v1 exists today, so no current breakage; future upgrade gap only. Downgraded to **Low**. |
| ARCH-1 | Legacy REST recall lets callers set arbitrary `permission_context` without any node filter | `node_allowed` is unconditionally overridden with `asset_node_filter` in `recall.ts`/`timeline.ts`; caller can still influence `user_id`/`team_ids`/`project_ids`/`allow_private`. Finding confirmed with this qualification. |
| SEC-1 | Skill management changes the `asset:skill:<id>` owner to the caller | False: `project_assets.ts:251` preserves `prior.owner_id`. The ACL bypass and arbitrary rebinding remain confirmed High. |
| SEC-3 | REST explain can expose any project's restricted graph/nodes | Bypass is limited to the server default project (`resolve_project_id` fallback), and returned edges are metadata only. Downgraded to **Medium** (High if that project holds sensitive ACL assets). |
| SEC-7 | `/mcp` is blocked only by a comment | Incorrect: passthrough allowlist already excludes `/mcp`. The real gap is that `compatibility()` runs before the allowlist and exposes write/ingest/query endpoints unauthenticated. Still **High** when dashboard is network-reachable. |
| SEC-11 | Secrets echoed to stdout generally | Only emitted in `--json`/silent structured output, not the default human panel. File permissions issue and JSON exposure confirmed. |
| SEC-14 | SDK transport provides no DNS-rebinding protection | Raw `error.message` leakage and loopback-only Host/Origin guard confirmed; SDK option behavior is unverified. Exposed binds require an API key, which bounds impact. |
| SEC-17 | No lockfile exists | False: `pnpm-lock.yaml` exists at repo root. Caret ranges and absence of an audit in CI remain; **Info** only. |
| COR-1 | Critical over-grant of restricted memories | Over-grant is real but limited to MCP explain/memory-resource paths and requires crafted/accepted ACL arrays; also causes legitimate team/private under-denial. Downgraded to **High**. |
| COR-2 | High-severity exposure from dropped team/source context | Fail-closed omission: team/source memories are denied, not leaked. Downgraded to **Medium**. |
| COR-4 | Auto conflict example `old.valid_from=100,new.valid_from=80,at=200` triggers supersession | With default `conflict_behavior:'auto'`, `new.valid_from >= old.valid_from` is required, so that example does not create a supersedes edge. Defect is real for explicit supersede/imports/backdated recorded time where intervals overlap. Downgraded to **Medium**. |
| COR-5 | Consolidation can self-amplify every ingest | Derived nodes are excluded from re-consolidation, so growth is duplicate accumulation from original patterns, not runaway self-amplification. Downgraded to **Medium**. |
| COR-6 | Rejected duplicate can create a world and pollute `worlddb` | False for true duplicates: a newly created world changes world ID and triggers rollback; `worlddb.upsert` occurs after the duplicate check. Working-memory/resolver side effects remain but are bounded/idempotent. Downgraded to **Low**. |
| COR-9 | Reranking can always invert head vs tail | `rerank_score` default weights are non-negative; inversion requires evidence adjustment/aggregate evidence reordering. MCP also clamps `k <= 32`, avoiding the issue on that path; public API/HTTP with `k` omitted or `> 50` remain affected. Still **Medium**. |
| COR-15 | Abort during `mapToHydrograph`/`applyImportPlan` await is caught and retried | These functions do not receive the abort signal, so typical aborts propagate at the generator/line 97. Blanket catch retrying any error and missing post-loop abort check remain. Downgraded to **Low / PROBABLE**. |
| PERF-1 | Critical per-space boot cost | Real but paid once per touched partition; unbounded partition cache is the more serious part. Downgraded to **High**. |
| PERF-2 | Critical recall scan | Real full-graph copy/scoring before `k`; absolute latency at realistic self-hosted scale is still modest, though it is the hottest path. Downgraded to **High**. |
| PERF-4 | High associative rebuild cost | Real O(E) rebuild and N tokenizations, but largely additive to PERF-2's dominant scan. Downgraded to **Medium**. |
| PERF-5 | High explain fan-out | Real O((1+degree)×E), but typical degree is small. Downgraded to **Medium**. |
| PERF-6 | High full materialization/sort | Real O(N log N + E), but modest at current realistic N. Downgraded to **Medium**. |
| PERF-7 | High auto-consolidation O(N²) | Gated behind `enable_consolidation` default off. Downgraded to **Medium**. |
| PERF-8 | High quota trigger scan | Expensive branch only runs when a `space_quotas` row exists. Downgraded to **Medium**. |
| PERF-11 | Medium duplicate payload columns | Duplicated fields are content/facets/contract only; vectors are not duplicated. Downgraded to **Low**. |
| PERF-14 | Medium unbounded caches | Rate-limit map is effectively capped near 10k; project cache is control-mode only; issue log grows only on corrupt rows. Downgraded to **Low**. |
| PERF-15 | Medium all-space budget overrun | Overrun bounded by `<= 64 × S` tokens; S is typically small. Downgraded to **Low**. |
| PERF-16 | Medium per-request runtime overhead | Absolute cost small for typical space counts. Downgraded to **Low**; merged with ARCH-11 Medium runtime hydration finding. |
| PERF-17 | Medium dashboard payload concern | Bounded by real world/timeline sizes. Downgraded to **Low**; merged with PERF-6. |
| PERF-19 | Export audit query must sort | `ORDER BY audit_id` walks the rowid PK (no sort). N+1 lookups and missing `(tenant,user,audit_id)` index remain; **Low**. |
| PERF-20 | No CI workflow exists | False: `.github/workflows/ci.yml` exists and runs `release:check` including `bench:ci`. Remaining claim is that gates are quality-only with tiny embedding-free smoke fixture. **Low / PROBABLE**. |
| TEST-1 | "two of 40 `src/**/*.test.ts` files" | There are **38** `src/**/*.test.ts` files, and only **one** of them is executed by CI. Still **Critical**. |
| TEST-3 | Migrations 1–4 run on empty tables | Migrations now define versions 1–6. Gap remains **High**. |
| TEST-4 | Only `space_quota.test.ts` uses filesystem transport | `incremental_sync.test.ts` uses it extensively, but only happy-path; guard tests still absent. **High**. |
| TEST-5 | Some gate branches have no assertions at all | Indirect coverage exists via control-mode/read-tools tests; direct gate table tests absent. Downgraded to **Medium**. |
| TEST-8 | No tests exist for 400/404 | A 400 and access-denial 404 are asserted in `control_mode.test.ts`; route-not-found 404, 413, invalid JSON and 405 remain untested. **Medium**. |
| TEST-9 | ~19 dashboard compatibility rewrites | Closer to 15 `if` branches; untested substance unchanged. **Medium**. |
| TEST-13 | All three alternation regexes accept unrelated failures | Only `project_memory.test.ts` has a realistic alternative failure; the other two assertions are reasonable outcome checks. **Low / PROBABLE**. |
| TEST-15 | No coverage tooling | Confirmed. |

---

## 5. Consolidated Findings

Format per finding: **Verified severity**, **status**, **confidence**, **source finding IDs**, exact references, verified issue, recommended fix, and verification note.

### Critical

#### LM-01 — CI never executes the test suite (and several test suites are unreachable)
- **Severity / status / confidence:** Critical · CONFIRMED · High
- **Sources:** TEST-1, TEST-6, TEST-18
- **References:** `.github/workflows/ci.yml:44`; `package.json:44-45,49,63,73,81`; `Makefile:19`; `benchmarks/src/check.ts:52-221`; `integrations/kilo-longmemory/package.json:17`
- **Verified issue:** `ci.yml` only installs dependencies and runs `pnpm release:check`. `release:check` does not invoke `pnpm test`; its only test-bearing call is `integration:check` → `integration:opencode:test`, which runs one `src` test file (`src/server/routes/project_context.test.ts`) and one integration test file. The 38 `src/**/*.test.ts` files, `test:tools`, `test:hosts`, dashboard tests, `bench:check` (`benchmarks/src/check.ts`) and `integrations/kilo-longmemory` tests never run. `Makefile:19` explicitly describes `make check` as running release checks without test suites. CI can be green while auth, ACLs, recall gates, persistence and connectors are broken.
- **Recommended fix:** Add required CI jobs (or extend `release:check`) that run `pnpm test`, `pnpm test:tools`, `pnpm test:hosts` (or per-host scripts), `npm --prefix dashboard test`, and `pnpm bench:check`. Split fast unit tests from slower integration tests; require at least the unit/security suites on every PR.
- **Verification:** Confirmed by reading workflow, scripts, Makefile and globbing test files. Original "40 files / two src files" count was corrected to 38 / one.

#### LM-02 — Authorization context is assembled independently per entry point and has drifted from the domain gate
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** ARCH-1, SEC-3, SEC-13, SEC-15, COR-1, COR-2
- **References:** `src/mcp/security/permissions.ts:88-107`; `src/core/recall/mode_gates.ts:59-84`; `src/mcp/runtime.ts:134-140,171-180`; `src/control/space_catalog.ts:178-188`; `src/server/routes/recall.ts:28-56,75-81`; `src/server/routes/timeline.ts:106-136`; `src/server/routes/explain.ts:28-37`; `src/server/routes/worlds.ts:19-23`; `src/server/routes/stats.ts:18`; `src/mcp/tools/explain.ts:38,64`; `src/mcp/tools/recall.ts:160,192`; `src/mcp/resources/memory.ts:28-30`; `src/core/project/project_memory.ts:695-699`
- **Verified issue:** `recall_permission` returns only `user_id`, `project_ids`, `allow_private: false` and `node_allowed`, dropping `team_ids` and `source_ids`; `mode_gates.can_access_node` supports both. `assert_node_readable` implements a separate subset (public/user/project only), ignores `scope`, `team_ids`, `source_id` and `allow_private`, so it denies legitimate team/private reads and can over-grant crafted `user_only`/`private`/team nodes if matching project IDs are present. Restricted HTTP recall/timeline narrow context, but legacy REST recall accepts caller-supplied `permission_context` for `user_id`/`team_ids`/`project_ids`/`allow_private` (node asset filter is applied). REST `explain` has no node/asset ACL check in legacy mode and omits `node_allowed` in control mode; `worlds` and `stats` routes do not apply project/world scoping.
- **Recommended fix:** Introduce one `permission_context_for(identity, space, requested)` builder that emits all fields (`user_id`, `team_ids`, `project_ids`, `source_ids`, `allow_private`, composed `node_allowed`) and make `recall_permission`, `assert_node_readable` (delegating to `can_access_node`), REST routes, MCP explain/resources and project code call it. Apply `assert_world_readable`/project filtering to worlds/stats. Remove or constrain legacy callers' raw permission context. Add table-driven tests for all scopes on MCP and REST.
- **Verification:** Re-read permissions, gates, runtime/space access, REST routes and MCP callers. Note: COR-1 was downgraded Critical→High, COR-2 High→Medium; SEC-3 High→Medium; this root cause is High.

#### LM-03 — Skill create/bind/archive bypasses asset ACL checks
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** SEC-1
- **References:** `src/mcp/tools/manage_skill.ts:37-53`; `src/core/project/project_skills.ts:147-158`; `src/core/project/project_assets.ts:247-251`; contrast `src/mcp/tools/manage_asset.ts:38-41`
- **Verified issue:** `manage_skill` routes `bind`/`archive` to project-manager methods without passing an access context. `project_skills` calls `registerAsset` without `access`; the manage-ACL guard in `project_assets.ts:247-250` is skipped when `access` is undefined. Any write-capable MCP caller can overwrite an existing `skill_id`'s instructions, bind it to arbitrary agents (with direct injection), change visibility or archive another owner's skill. Owner is not changed (`prior.owner_id` preserved), correcting the original report.
- **Recommended fix:** Thread `memory_asset_access` into create/bind/archive skill operations. Require `decide_memory_asset_access(prior, access, 'manage')` before versioning, binding or archiving, and reject reuse of an existing skill ID without manage permission. Mirror `manage_asset.ts`.
- **Verification:** Read all four files; confirmed skipped guard and owner-preservation line.

#### LM-04 — Asset ACLs trust caller-supplied identities and omit required subject context
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** SEC-2, SEC-6, ARCH-6
- **References:** `src/mcp/tools/asset_catalog.ts:44-48,100-104`; `src/mcp/security/permissions.ts:23-32,34-42,66-86`; `src/mcp/runtime.ts:137-138,176-177`; `src/control/space_catalog.ts:184-185`; `src/core/project/project_assets.ts:83-90,297-325`; `src/server/routes/project_context.ts:34-35,44`; `src/mcp/resources/project_context.ts:36-40`; `src/core/project/project_memory.ts:341-353`
- **Verified issue:** `resolve_agent`/`resolve_framework` fall back to caller-provided values whenever authenticated access does not carry them (control-mode `access_for` sets both to `null`), and `task_id` is copied unvalidated; asset ACL matching directly compares those values. `project_context` REST sends only `{user_id}` and accepts body `agent`/`framework`, while the MCP resource calls `getProjectContext` with defaulted `{}` access; deny ACLs for team/role/agent/task never match, and project-visible assets can be returned. Separately, `mcp_access` has no `task_id`/`asset_access` support, so a task-bound asset visible in catalog/loadout is filtered out of recall/explain.
- **Recommended fix:** Derive `agent_id`, `framework`, `task_id`, `user_id`, `team_ids` and roles exclusively from authenticated token/session context; reject conflicting caller-supplied values; validate task scope. Pass the full access context through `project_context` and node-level asset filters. Add optional `task_id` to `mcp_access`/`asset_node_filter` and populate it from tool input.
- **Verification:** Confirmed both null-default branches, route/resource defaults, ACL matching, and recall/explain omission. SEC-2/SEC-6 confirm the identity chain; ARCH-6 confirms the task visibility gap.

#### LM-05 — Dashboard proxy injects the server API key without caller authentication
- **Severity / status / confidence:** High (High when dashboard is reachable beyond localhost) · CONFIRMED · High
- **Sources:** ARCH-5, SEC-7
- **References:** `dashboard/app/api/longmemory/[...path]/route.ts:21-29,92-211,213-216,221-239`; `dashboard/lib/proxy_path.mjs:5-40`; `src/server/middleware/auth.ts:43-52`; `src/server/config.ts:75-86,91,130-131`
- **Verified issue:** The proxy attaches `x-api-key` from `LONGMEMORY_API_KEY`/`OM_API_KEY` to every upstream request and performs no caller authentication. `compatibility()` runs before `safe_proxy_segments`/`proxy_target_allowed`, exposing `/memory/add`→`/v1/ingest`, `/memory/query`, `/v1/space/*`, `/v1/*`, etc. Legacy mode (`auth.ts:50-51`) accepts that key, giving anyone who can load the dashboard full API access; control mode ignores `x-api-key` and requires a bearer token, so proxied calls fail (and the proxy has no bearer forwarding). In legacy mode with no API key set, the server itself returns a legacy identity unauthenticated; the default bind is loopback, which limits exposure unless the dashboard/server is network-reachable.
- **Recommended fix:** Authenticate dashboard users before proxying and exchange/derive upstream credentials per user; refuse to mount the proxy in control mode unless bearer forwarding is implemented; move `compatibility()` behind the same path allowlist and validate its targets; do not expose ingest/write compatibility routes unauthenticated; keep dashboard bound to loopback by default.
- **Verification:** Read the full route, proxy path helper, auth middleware and server config. Correction: `/mcp` is already excluded by the passthrough allowlist; the compatibility-before-allowlist ordering is the verified gap.

#### LM-06 — Connector HTTP fetches are SSRF-prone and forward credentials to discovered URLs
- **Severity / status / confidence:** High · CONFIRMED · High (SSRF) / Medium (credential forwarding depends on redirect/GHE behavior)
- **Sources:** SEC-4
- **References:** `src/connectors/transports/base.ts:81-90`; `src/connectors/transports/web.ts:46-48,75-77`; `src/connectors/transports/rest.ts:91,107`; `src/connectors/transports/github.ts:247,358-364`; `src/connectors/extraction/content_extractor.ts:151-160`
- **Verified issue:** `connector_transport.request` calls a raw fetcher without scheme validation, IP-range checks or redirect controls. Web/RSS/sitemap transports fetch arbitrary configured URLs and follow `<loc>` values from XML; REST fetches configured URLs; GitHub transport fetches `content.download_url` from API responses while attaching `authorization: Bearer ...`; `content_extractor` uses bare `fetch`. User-configurable connector config can therefore drive server-side requests to localhost, private networks or cloud metadata and leak tokens to external URLs.
- **Recommended fix:** Add a central outbound request guard used by every connector and extractor: allow only http/https, resolve and block loopback/private/link-local/multicast/metadata ranges before every hop and after redirects, cap redirects and response sizes, strip auth headers on cross-origin redirects/API-supplied URLs, and restrict GitHub `download_url` hosts.
- **Verification:** Re-read all five files and grep found no private-range/IP guard in `src`; no live requests made.

#### LM-07 — `sync_connector` can consume server-environment cloud credentials
- **Severity / status / confidence:** High (conditional on cloud env tokens being set) · CONFIRMED · Medium
- **Sources:** SEC-5
- **References:** `src/mcp/tools/sync_connector.ts:26-38`; `src/core/project/project_memory.ts:147,545`; `src/connectors/transports/base.ts:92-94`; `src/connectors/registry.ts:82-86`; `src/connectors/cloud/cloud_transports.ts:69,148,187`; `src/connectors/adapter_connector.ts:41-45`
- **Verified issue:** `longmemory_sync_connector` checks only `assert_write_allowed` and project resolution, then syncs the given connector ID. Project memory loads `default_connector_registry` with `{}` config; `credential()` falls back to process env names such as `GOOGLE_ACCESS_TOKEN`, `MICROSOFT_GRAPH_TOKEN`/`ONEDRIVE_ACCESS_TOKEN`, `NOTION_API_KEY`/`NOTION_TOKEN`. In a multi-tenant control deployment with those env vars set, any space writer can import the server operator's cloud data into their project and read it via recall/export.
- **Recommended fix:** Require per-identity/per-space connector credentials and an allowlist of permitted connector IDs in control mode; never use process-global cloud credentials for caller-triggered sync; audit connector ID use and deny cloud connectors absent explicit project-scoped authorization.
- **Verification:** Confirmed tool gate, registry config and env fallback; conditional on env credentials being configured.

#### LM-08 — Core imports `SqliteStore`, runs raw SQL and forms an import cycle with stores
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** ARCH-2
- **References:** `src/core/create_memory.ts:40,293,306,317-320,644-647,656-666,684-685,691,701,901`; `src/stores/index.ts:23,34-52`; `src/stores/sqlite/sqlite_store.ts:17-22,298-314`
- **Verified issue:** `create_memory.ts` imports the concrete `SqliteStore`, holds `SqliteStore | null`, and directly runs SQL against `embedding_cache`, `space_quotas`, `hydro_nodes`, `audit_log` and `connector_sync_cursors`. `SqliteStore` imports core runtime values and executes edge semantics in `execute_edge_transaction`. `MemoryStore` lacks methods for these side tables and leaks SQLite query option types from `./sqlite/queries.js`. The store abstraction is not a seam; schema changes require synchronized edits in core, and core/store cannot be tested independently.
- **Recommended fix:** Add semantic methods to `MemoryStore` (or move these subsystems to store modules) and type `create_memory` against the interface via a factory; move `execute_edge_transaction` orchestration into core and leave persistence primitives in the store; remove store-specific query types from the interface.
- **Verification:** Read both files and interface. Confirmed imports, raw SQL and missing methods.

#### LM-09 — `grounds` edges target node IDs while grounded recall treats targets as WorldDB fact refs
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** COR-3
- **References:** `src/core/engine/ingest_engine.ts:431-435,459`; `src/core/recall/grounded_recall.ts:104-120`; `src/core/memory/reconsolidation.ts:225-237`; import paths `src/core/create_memory.ts:786-799`; `src/core/project/project_ingest.ts:53,124`
- **Verified issue:** Ingestion creates a `grounds` edge with `to = target.id` (the exocortex node ID). Grounded recall and reconsolidation read `edge.to` as a WorldDB fact reference (`worlddb.get(edge.to)`) and let that override `node.grounding.worlddb_ref`. When explicit node IDs, connector imports, or project imports make node ID differ from the grounding ref, `worlddb.get(edge.to)` returns null and the endocortex memory is classified subjective/ungrounded.
- **Recommended fix:** Prefer `node.grounding.worlddb_ref` for fact lookup, or resolve the edge target node and use its `grounding.worlddb_ref`; only treat an edge target as a fact ref if `worlddb.get(edge_ref)` succeeds. Add tests for explicit IDs and connector/project imports.
- **Verification:** Traced producer and both consumers; no fallback exists.

#### LM-10 — Per-partition lazy engine boot performs synchronous integrity checks, double decode/hash and eager indexing; partition cache is unbounded
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** PERF-1
- **References:** `src/control/space_catalog.ts:191-207`; `src/core/create_memory.ts:294-301,325-358`; `src/stores/sqlite/sqlite_store.ts:62-80,172-180`; `src/stores/sqlite/integrity.ts:41-57,76-95`; `src/core/engine/ingest_engine.ts:142-144,502-510`; `src/core/recall/recall_text.ts:138-143`; `src/core/recall/candidate_selection.ts:114-141`
- **Verified issue:** `space_catalog.memories` caches every opened partition for process lifetime with no eviction. Opening a partition runs `startup_integrity_check: true`, which `quick_check`s and decodes/validates every node; `load_nodes()` then re-parses/re-hashes the same rows. Node indexing eagerly warms tokenizers and vector norms, and `IngestEngine` reconstructs relationship indexes with a full sort. First access per partition blocks the event loop; RSS grows with number of touched partitions.
- **Recommended fix:** Make startup integrity checking opt-in/background and avoid double decode (return decoded nodes from check or skip full per-node verification on hot opens); bound `space_catalog.memories` with LRU/refcount eviction; make relationship-index rebuild lazy.
- **Verification:** Confirmed each cited path; original Critical downgraded to High because cost is per-touched-partition, though the cache leak is serious.

#### LM-11 — Recall copies and scores the entire active graph before applying `k`; associative recall rebuilds edge maps per query
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** PERF-2, PERF-4
- **References:** `src/core/recall/candidate_selection.ts:48-53`; `src/core/recall/strict_recall.ts:52,59-82,85-130`; `src/core/recall/associative_recall.ts:366-424,584-641,659-686,684,720-732,728-818,909-911`; `src/core/create_memory.ts:539`; `src/core/recall/activation_spread.ts:62-121,173-185,229-240`; `src/core/memory/durable_graph.ts:167-169`
- **Verified issue:** `active_nodes()` allocates a full array copy of hot nodes for every recall. Strict scoring calls `score_candidate` for every admitted node before the k-limit check; associative scoring likewise runs full vector/lexical/activation/matrix scoring over all admitted nodes before truncation. Associative recall separately rebuilds edge transition maps over all edges per query (`build_transitions`/`build_legacy_transitions`), scans bundles across all nodes/edges, and calls `recall_tokens(query.text)` inside the per-node polarity calculation.
- **Recommended fix:** Expose an iterator over hot nodes; prefilter candidates and use top-k pruning/negative pruning before full scoring; add an inverted/FTS or vector index; hoist query tokenization; cache normalized transition maps keyed by graph revision (or maintain adjacency in `DurableGraph`); build conversation bundles from `refers_to` adjacency only for selected anchors.
- **Verification:** Confirmed candidate limit and scoring order; PERF-4 is additive O(E) cost on top of PERF-2's O(N).

#### LM-12 — REST recall returns full records, vectors and every rejected trace candidate, with no default `k`
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** PERF-3
- **References:** `src/server/routes/recall.ts:70-71,83-105,110-114`; `src/server/app.ts:125-131,233-235`; `src/core/recall/strict_recall.ts:73-80,85,115-118,137-146,149-159`; `src/core/recall/associative_recall.ts:596-604,915-924,972`; contrast `src/mcp/tools/recall.ts:35-54`; `src/mcp/tools/common.ts:24-33`; `src/mcp/tools/read_scope.ts:122-128`
- **Verified issue:** REST recall strips only `space`/`permission_context`, never defaults `k`, and returns the full engine result. With `k` omitted, all accepted items and all rejected trace candidates are serialized; each node record includes vectors. The success path serializes synchronously with `JSON.stringify` at `app.ts:235`. MCP recall compacts nodes, filters trace to included IDs and strips vectors, so REST and MCP have very different payload semantics.
- **Recommended fix:** Apply MCP-style compaction on REST (IDs/score by default, full records/vectors opt-in), default and cap `k`, summarize or cap rejected trace candidates, and paginate/stream large responses.
- **Verification:** Read route, MCP shaping, strict/associative result construction and app serializer. Citation note: `app.ts:130` is the error-path serializer; success path is `:235`.

#### LM-13 — Connector sync clones and rewrites the full cursor per item and runs an O(E) explain per node
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** PERF-9
- **References:** `src/core/connectors/connector_ingest.ts:117-129,142,144-174`; `src/core/create_memory.ts:563-572,687-702`
- **Verified issue:** Each synced item is pushed into an unbounded `report.plans` plus growing ID arrays, `structuredClone(cursor)` plus `JSON.stringify` persists the entire cursor to SQLite per item via `setConnectorCursor`, and every plan's created nodes call `memory.explain(node.id)` (copying all edges and filtering twice) to detect existing nodes. Initial syncs with thousands of items become quadratic in cursor size and item×edge work, and crash replay repeats the explain cost.
- **Recommended fix:** Batch cursor persistence (every K items/at completion), mutate or copy-on-write a staged cursor rather than cloning the full object per item, use `applyImportPlan` deltas or a cheap `nodeExists`/`loadNode` instead of `explain`, cap/summarize `report.plans`, and avoid keeping all plans in memory.
- **Verification:** Confirmed per-item clone/write/explain and unbounded arrays.

#### LM-14 — Publish workflow references non-existent legacy package directories and a different Node version
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** TEST-2
- **References:** `.github/workflows/publish-sdks.yml:40,59,78,120,136,156`; `.github/workflows/ci.yml:40`; `packages/` directory listing
- **Verified issue:** `packages/` contains only `longmemory-py/`, but `publish-sdks.yml` runs `npm publish ./packages/openmemory-js` and builds `packages/openmemory-py`. The legacy bridge jobs therefore fail on every release/`target=all`. The npm job also uses Node 24 while CI and other jobs use Node 22.
- **Recommended fix:** Remove the obsolete legacy bridge jobs or restore the directories; align all jobs and CI to one pinned Node version; add an `npm pack --dry-run`/build check to CI and review workflow release gating.
- **Verification:** Confirmed by directory listing and line-by-line workflow read.

#### LM-15 — SQLite migration upgrade path (including destructive v3 rewrite) is untested
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** TEST-3
- **References:** `src/stores/sqlite/migrations.ts:65-75,128-147`; `src/stores/sqlite/sqlite_store.ts:72-76`
- **Verified issue:** Migration 3 moves `worlds.world_json` `node_refs`/`edge_refs` into `world_node_refs` via `json_each` and then clears those JSON arrays. No test references `apply_migrations`; tests only create fresh databases. A regression can silently drop memberships on upgrade. (Migrations now run versions 1–6, not 1–4 as originally stated.)
- **Recommended fix:** Add upgrade tests starting from populated v1/v2 databases, assert refs are normalized and `world_json` cleared, migration table advances, second run is a no-op, and injected failure rolls back appropriately.
- **Verification:** Read migration runner and grepped tests; no upgrade test exists.

#### LM-16 — Connector path-escape, root, size and pure document transport guards have no adversarial tests
- **Severity / status / confidence:** High · CONFIRMED · High
- **Sources:** TEST-4
- **References:** `src/connectors/transports/filesystem.ts:45,50,68,103-104,124-128`; `src/connectors/extraction/document_transport.ts:97-101`; tests `src/core/connectors/incremental_sync.test.ts`, `src/core/space_quota.test.ts:40-65`
- **Verified issue:** Error codes `path_escape`, `invalid_root`, `file_too_large` and `not_file` appear only in production code, not tests; `document_transport` has no tests. Existing tests use filesystem connector only on happy paths. Weakening path normalization, symlink handling or size limits could allow reads outside the configured root without failing CI.
- **Recommended fix:** Add unit tests for traversal, absolute paths, encoded separators, symlinks (including loops), oversize files, non-files, missing/non-directory roots, asserting error codes and that no read occurs; cover both filesystem and document transports.
- **Verification:** Confirmed guards and grep; corrected original claim that only one test uses filesystem transport.

### Medium

#### LM-17 — Authorization and not-found failures use raw `Error`, causing string-based mapping/audit classification
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** ARCH-3
- **References:** `src/mcp/security/permissions.ts:35,40,45,50,62,79,100,106,111`; `src/server/middleware/errors.ts:36-56`; `src/mcp/tools/common.ts:69`; `src/server/routes/manage_project_memory.ts:21-23`
- **Verified issue:** Permission/tool/read-only/world errors are plain `Error`. `clean_error` handles only `control_error`, `api_error` and a hard-coded quota trigger message; everything else becomes HTTP 500 `internal_error`. Audit outcome is decided by `/not allowed|read-only|permission denied/i` on message text, and REST project not-found is detected with `error.message.includes('not found:')`. Concrete reachable REST impact includes project mismatch in `manage_project_memory`; MCP tool errors mostly stay in tool responses, hence downgrade from High.
- **Recommended fix:** Add typed errors for permission denied, tool not allowed, read-only and not-found; map them in `clean_error` and audit by code; make project-memory methods throw typed not-found errors.
- **Verification:** Re-read all cited lines; confirmed narrowed impact.

#### LM-18 — HTTP ingest accepts unvalidated contracts; malformed source permissions poison recall/explain
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** ARCH-4, COR-10
- **References:** `src/server/routes/ingest.ts:36,42-44`; `src/server/middleware/errors.ts:91-95`; `src/core/engine/ingest_engine.ts:323-333`; `src/core/recall/mode_gates.ts:62-83`; `src/mcp/security/permissions.ts:102-106`; contrast `src/mcp/tools/ingest.ts:35-39`; `src/core/project/project_ingest.ts:42-50`
- **Verified issue:** REST ingest only checks that `contract` is an object, then spreads caller contract last in `contract_for`, allowing arbitrary fields including `source_permission`, `privacy_level` and `use_for_reasoning` to replace defaults. Malformed `source_permission` (e.g. missing `user_ids`/`team_ids`/`project_ids`) causes uncaught `TypeError` in recall/explain gate dereferences, poisoning recall for the space until the node is removed. MCP ingest goes through project write/validation path; REST bypasses project lineage. Cross-tenant boundary is not crossed because spaces are separate partitions and default source permission is already public.
- **Recommended fix:** Create shared ingest/recall services and schema validation; whitelist contract fields rather than spreading; validate/normalize each `source_permission` scope with arrays defaulted/fail-closed; use defensive array access in gates; add malformed-input tests.
- **Verification:** Confirmed spread order, missing validators and TypeError paths; severity bounded by partition isolation.

#### LM-19 — CLI identity resolution is disconnected from memory config; dry-run sync creates inconsistent read-only state
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** ARCH-8
- **References:** `src/cli/context/config_loader.ts:90`; `src/cli/context/cli_context.ts:98-104,125`; `src/cli/commands/connectors/sync.ts:43-45`; contrast `src/server/config.ts:111-112`
- **Verified issue:** `config_loader` resolves `user_id` from `--user`/env/file, but `memory_config` hardcodes `tenant_id:'default', user_id:'default'` and ignores `context.user_id`. Dry-run sync passes `user_id: context.user_id, readonly: true` for memory but constructs `project_memory` without `readonly`; `createProject`/`linkSourceToProject`/`applyImportPlan` can attempt writes and fail deep in the store. CLI and server can therefore address different partitions.
- **Recommended fix:** Thread resolved tenant/user identity through `memory_config` and all manager constructors; introduce one `project_for_context(context,{readonly})`; enforce read-only consistency between memory and project managers.
- **Verification:** Confirmed constructor calls, hardcoded identity and missing readonly flag.

#### LM-20 — REST rebuilds runtime/project state per request and only MCP shares the project cache
- **Severity / status / confidence:** Medium · CONFIRMED · Medium
- **Sources:** ARCH-11, PERF-16
- **References:** `src/server/app.ts:172-183,201`; `src/mcp/runtime.ts:125-140,240-298,305-320`; `src/server/routes/project_context.ts:39-45`; `src/server/routes/manage_project_memory.ts:15-17`; `src/control/space_catalog.ts:124-146`; `src/core/create_memory.ts:578-584`
- **Verified issue:** `mcp_projects` is created only for MCP requests and passed only when `mcp_request` is true; REST gets `null`, so each REST project access rebuilds a manager and hydrates project root worlds. Request handlers never call `runtime.close()`. Runtime construction repeatedly calls `catalog.spaces()` (constructor + write_default + space), each sorting memberships; `for_space` constructs nested runtimes; world lookups copy/filter/sort the world list. Overhead is small at low space counts but structural and repeated.
- **Recommended fix:** Share one project cache/service across MCP and REST with eviction; close request runtimes in `finally`; cache space descriptors per identity/request; reuse parent runtime for `for_space`; index worlds by project metadata.
- **Verification:** Confirmed `runtime_for(..., mcp_request ? mcp_projects : null)` and absence of `close`; combined ARCH-11 Medium with PERF-16 Low.

#### LM-21 — `ProjectMemoryContract` is a lossy parallel model; hierarchy worlds share one contract
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** ARCH-12
- **References:** `src/core/project/project_world.ts:20-30,102-112,119-133,135-154`
- **Verified issue:** `project_contract_to_memory` maps only `visible_to_user`/privacy/source-permission and never reads `visible_to_team` or `visible_to_project_agents` (dead fields). The same project-scoped contract is attached to tenant, organization, project and every kind world, losing per-level visibility semantics.
- **Recommended fix:** Use one contract schema with explicit mapping; derive per-world-level contracts; add round-trip tests for visibility fields.
- **Verification:** Confirmed mapping, dead fields via grep and hierarchy construction.

#### LM-22 — Loadout `excluded` diagnostics leak ACL-denied asset IDs and reasons
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** SEC-8
- **References:** `src/core/project/project_assets.ts:312-315,342-356`; `src/core/project/project_context.ts:81,153-163`; `src/core/project/project_context_result.ts:37`; `src/mcp/tools/asset_catalog.ts:105-111`
- **Verified issue:** For denied assets, loadout construction records `asset_id`, status reason and `denied by <subject_type>:<subject_id>`. This array is retained through project context and returned in asset catalog responses, allowing unauthorized callers/LLMs to enumerate restricted asset IDs, statuses and ACL subjects.
- **Recommended fix:** Filter unreadable assets before building diagnostics or redact entries for denied assets; never expose ACL subject identifiers to clients/LLMs.
- **Verification:** Confirmed propagation through project context/result and catalog.

#### LM-23 — MCP resources and prompts are not gated by the tool allowlist
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** SEC-9
- **References:** `src/mcp/mcp_server.ts:80-99`; `src/mcp/security/tool_allowlist.ts:16-42`; `src/mcp/runtime.ts:139,179`
- **Verified issue:** `create_longmemory_mcp` gates tool registration by `allowed_tools` but registers all resource handlers and prompts unconditionally. Default allowlist is all 16 tools, so restriction only applies when an operator configures a subset; resources/prompts remain exposed and bypass the intended boundary.
- **Recommended fix:** Gate resource/prompt registration with the allowlist or a separate resource/prompt allowlist; default deny for explicitly restricted configurations; test allowlist enforcement across tools/resources/prompts.
- **Verification:** Confirmed registration flow and default allowlist.

#### LM-24 — MCP audit log has weak permissions, shared space path, synchronous request-path writes and untested persistence
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** SEC-10, PERF-13, TEST-11
- **References:** `src/mcp/security/audit.ts:34-55`; `src/server/app.ts:161-183,201`; `src/mcp/runtime.ts:193`; `src/mcp/tools/common.ts:46-72`; contrast `src/control/control_db.ts:152,429`; tests `src/mcp/tools/write_tools.test.ts:196-198`
- **Verified issue:** Audit files are created/appended with default umask (no `0o700` directory/`0o600` file), all spaces share one `${db_path}.mcp-audit.jsonl` path, and every tool call runs synchronous `mkdirSync`+`appendFileSync` on the request path. The legacy memoized handler retains an unbounded `values` array (control mode creates per-request runtimes, limiting that part). No test constructs `mcp_audit_log` with a path or asserts JSONL persistence.
- **Recommended fix:** Create/verify directories/files with `0o700`/`0o600`, partition by tenant/space, use an async bounded audit sink/queue, rotate/retain logs, share sink across control requests, remove raw error text, and add temp-path persistence tests.
- **Verification:** Confirmed permissions, shared path, sync writes, legacy array growth and test absence.

#### LM-25 — CLI connector config is written with default permissions and secrets can appear in JSON output
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** SEC-11
- **References:** `src/cli/context/config_loader.ts:68-73`; `src/cli/commands/connectors/add.ts:46-48`; `src/cli/commands/connectors/sync.ts:33`; `src/cli/output/pretty.ts:27-33`; contrast `src/cli/client/client_config.ts:109-117`
- **Verified issue:** `save_local_config` writes `.longmemory/config.json` with no explicit modes, storing arbitrary connector headers/tokens. `pretty` emits the full `config` object in `--json`/silent output (default human panel does not echo it). Other client config code correctly uses `0o700`/`0o600`.
- **Recommended fix:** Create `.longmemory` with `0o700` and config with `0o600` (reassert/atomic write); redact secrets from result/JSON output; prefer env/secret references over inline tokens.
- **Verification:** Confirmed file modes and output path; corrected stdout claim to JSON mode only.

#### LM-26 — Untrusted asset/skill content can be bound for direct injection into other agents
- **Severity / status / confidence:** Medium · CONFIRMED · High (data flow) / Medium (exploitation)
- **Sources:** SEC-12
- **References:** `src/core/project/project_assets.ts:328-335`; `src/core/project/project_skills.ts:153-156`; `src/core/project/project_context.ts:153-163`; `src/mcp/tools/manage_asset.ts:51-58`; `src/mcp/tools/manage_skill.ts:51-58`
- **Verified issue:** Asset `injection_mode: 'direct'` returns raw `asset.payload`; skills hardcode direct bindings targeting arbitrary agent IDs; project context copies selected payloads verbatim without provenance or trust demarcation. Combined with LM-03/LM-04, any writer can create/rebind content injected into another agent's context (prompt-injection/agent-trust boundary).
- **Recommended fix:** Treat asset/skill content as untrusted data with provenance boundaries; disallow raw direct injection for non-owned assets or require approval/trusted status; restrict cross-identity bindings; enforce manage-ACL on bindings; add tests for cross-owner binding and injection mode restrictions.
- **Verification:** Confirmed direct payload and binding flow.

#### LM-27 — Supersession writes recorded time into `valid_to` instead of replacement `valid_from`
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-4
- **References:** `src/core/edges/handlers/supersedes.ts:25-34`; `src/core/engine/ingest_engine.ts:211,421-426`; `src/core/create_memory.ts:786-794,834-837`
- **Verified issue:** The handler sets old node `valid_to = ctx.now` (recorded/event time) rather than the replacement's `valid_from`. When recorded time differs from replacement valid time (explicit `conflict_behavior:'supersede'`, backdated events, connector/import plans with record time != document time), old intervals overlap or gap; historical recall is wrong. The originally cited `old=100,new=80,at=200` auto-conflict example does not create a supersedes edge; overlap scenarios such as old `100..`, new `150..`, recorded `200` do.
- **Recommended fix:** Set `valid_to` from `new_node.temporal.valid_from` (with interval guard/clamp), retain `superseded_at = ctx.now`, reject/clamp replacement intervals starting before old, and test explicit/backdated/import supersession.
- **Verification:** Confirmed handler/context; original trigger corrected; severity High→Medium.

#### LM-28 — Consolidation is non-idempotent because derived IDs hash `ctx.now` and no dedupe exists
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-5
- **References:** `src/core/memory/consolidation.ts:181-206,240-278`; `src/core/memory/reflection_builder.ts:41-52`; `src/core/memory/procedure_builder.ts:42-52`; `src/core/hash/content_hash.ts:39-47,89-96`; `src/core/memory/durable_graph.ts:52-64`; `src/core/memory/reconsolidation.ts:403-418`; `src/core/memory/pattern_detector.ts:126-133`
- **Verified issue:** Derived nodes include `valid_from/recorded_at/observed_at` timing (including `ctx.now`) in identity, and the node ID is `node:${hash_node(draft)}`. `consolidate_memories` creates nodes/edges without checking existing ones. Re-running consolidation over the same source patterns with a new clock creates duplicate derived nodes/edges. Derived nodes are excluded from pattern detection, so this accumulates duplicates rather than infinitely self-amplifying.
- **Recommended fix:** Give derived nodes deterministic IDs/pattern keys from kind plus sorted source IDs or a stable pattern key; exclude timing from derived identity; check existing node/edge IDs or dedupe derived patterns before emitting; add repeated-run idempotency tests.
- **Verification:** Confirmed hash policy, builder timing fields and no existence check; severity High→Medium.

#### LM-29 — WorldGraph/EntityResolver capture construction time and placement history is not persisted
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-7, COR-16
- **References:** `src/core/engine/ingest_engine.ts:130-135`; `src/core/create_memory.ts:330,339,347-357`; `src/core/worlds/recursive_world.ts:131-137,191-204,215-238,255-269,306-378`; `src/core/resolver/entity_resolver.ts:81-89,123-124,210-231,259-268`
- **Verified issue:** `WorldGraph` and `EntityResolver` store `this.now = Date.now()` at construction and use it for placements, `updated_at`, aliases, same-as edges and drift; later ingests get startup time unless an explicit `observed_at` overrides. `placement_history` is never persisted in SQLite; reload synthesizes one `{from:null, to:node.world.world_id, at:node.temporal.recorded_at}` entry per node, losing moves/timestamps. Live initial placements also use construction time, differing from reloaded values.
- **Recommended fix:** Inject a clock function (`() => number`) or explicit `at` arguments throughout world/resolver mutations; wire engine/import time; persist placement history in a table/event log and restore verbatim (or document as ephemeral and stop presenting it as durable history). Add restart parity tests.
- **Verification:** Confirmed constructor timestamps and grep showing no persistence for placement history; merged COR-7 Medium + COR-16 Low.

#### LM-30 — Auto-consolidated nodes are added to the triggering world but carry/persist a different world
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-8
- **References:** `src/core/engine/ingest_engine.ts:222-251,257-262`; `src/core/memory/consolidation.ts:173-185,211-216`; `src/core/memory/reflection_builder.ts:44-45`; `src/core/memory/procedure_builder.ts:45`; `src/core/create_memory.ts:476-482`; `src/core/worlds/recursive_world.ts:194-201`
- **Verified issue:** Consolidated node builders set `node.world = newest.world` (e.g. `W2`), but ingestion adds all consolidated IDs to the triggering event's world `W1` with default primary membership; persistence then stores the ref under `node.world.world_id` (`W2`). Before reload, primary world/membership says `W1` while node world says `W2`; after reload, membership/primary becomes `W2`. World-scoped recall and world queries differ across restart.
- **Recommended fix:** Add each consolidated node to its actual `node.world.world_id`, or force `node.world` to the triggering world consistently; scope pattern detection by world subtree or document cross-world behavior; include all affected worlds in diff; add reload parity test.
- **Verification:** Confirmed mismatch and persistence path.

#### LM-31 — Associative reranking leaves returned items unsorted/inconsistent with scores
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-9
- **References:** `src/core/recall/associative_recall.ts:728-732,820-848,882-884,915-924,972`; `src/core/recall/rerank.ts:105-107,223-226`; `src/mcp/tools/recall.ts:120,158,190`
- **Verified issue:** Only the head slice (`rerank_depth`, default 50) is reranked/sorted and written back into an array that may be longer; the tail is never re-sorted. Public recall with `k` omitted or `> 50` can return items whose scores do not imply order, inconsistent with `trace.candidates`. Default rerank weights are non-negative; inversion requires evidence adjustments/aggregate evidence reordering. MCP clamps `k <= 32` so its path is usually unaffected.
- **Recommended fix:** Merge head with untouched tail and sort the full list by final score with deterministic tie-breaking before truncation/return, or represent aggregate ordering separately from score; add tests with `>50` items and negative/adjusted head scores.
- **Verification:** Confirmed head-only writeback and narrowed trigger.

#### LM-32 — Markdown parser corrupts `#`-ending headings and uses line-number-qualified section identity
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-11
- **References:** `src/connectors/local/markdown_parser.ts:39-45,57-58`; `src/connectors/docs/docs_mapper.ts:37-40,57-58`; `src/connectors/plan_helpers.ts:48,105-108`; `src/core/connectors/connector_ingest.ts:117-141`
- **Verified issue:** The closing-`#` loop removes hashes without requiring preceding whitespace, so `# C#` becomes `C` (metadata/title loss; slug happens to match). Section keys include line numbers (`:${current.line + 1}`), and node IDs hash key plus start/end line metadata. Inserting a line shifts every subsequent section key/line metadata, changes node IDs even for unchanged section text, and causes supersession/duplicate historical section nodes during sync.
- **Recommended fix:** Strip closing hashes only when preceded by whitespace; derive section keys from stable heading path/slug plus occurrence disambiguator; keep line numbers as metadata excluded from node identity; retain sections by stable key/checksum where appropriate.
- **Verification:** Confirmed both parser sub-issues and retention/supersession path.

#### LM-33 — `document_transport` ignores cursors, truncates listings and synthesizes false deletions
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** COR-12
- **References:** `src/connectors/extraction/document_transport.ts:56-75`; `src/connectors/adapter_connector.ts:56-60,74-113`; `src/core/connectors/connector_ingest.ts:96`
- **Verified issue:** `list_items` never reads `query.cursor`, caps traversal at `query.limit ?? 10_000`, and always returns `next_cursor: null`. The adapter's pagination loop stops after one page and treats the listing as complete. Any `listSources` limit below file count truncates silently; sync without a limit truncates above 10k files. Incremental deleted synthesis then emits `deleted` for previously synced files omitted from the truncated listing, pushing live files into deletion/supersession.
- **Recommended fix:** Implement deterministic pagination (offset or last-path cursor), honor `query.cursor`, return `next_cursor` whenever truncated, and only synthesize deletions after a complete listing (or have transport guarantee full enumeration).
- **Verification:** Confirmed transport/adapter/ingest flow and false-deletion path.

#### LM-34 — `explain` performs O(E) edge filtering per call; route does N+1 fan-out of endpoint explains
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** PERF-5
- **References:** `src/core/create_memory.ts:563-572`; `src/server/routes/explain.ts:31-36`
- **Verified issue:** `explain` copies all edges and filters them twice for incoming/outgoing. The REST explain route calls full `memory.explain(id)` once per incoming/outgoing endpoint inside `Promise.all` to check readability, making cost O((1+degree)×E). The calls are synchronous so they do not parallelize.
- **Recommended fix:** Maintain `from→edges`/`to→edges` adjacency maps in `DurableGraph` (or indexed SQLite lookup); check endpoint access using `get_node` + `can_access_node` rather than full explain; compute incoming/outgoing in one pass.
- **Verification:** Confirmed; severity High→Medium due realistic small degree.

#### LM-35 — Timeline/historical/stats build and sort the full graph before pagination/summary; dashboard amplifies full payloads
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** PERF-6, PERF-17
- **References:** `src/core/create_memory.ts:578-584,597-609,610-636`; `src/core/recall/historical_recall.ts:77-109`; `src/core/recall/timeline_builder.ts:102-133`; `src/core/recall/subject_relevance.ts:36-37`; `src/server/routes/timeline.ts:46-54,56-85,163-204`; `src/server/routes/stats.ts:18`; `dashboard/app/api/longmemory/[...path]/route.ts:95-98,106-116,120-143,149-167`; `src/server/routes/worlds.ts:25-32`; `src/stores/sqlite/sqlite_store.ts:196-218`
- **Verified issue:** Timeline and stats always materialize/copy/sort all active/archived nodes (timeline asks historical recall with empty query, which treats every node as relevant), build supersession chains over all edges and apply full filters; `getStats` copies node lists twice; `getTimeline` aliases `trace.entries` to the same array, doubling serialized entries. All-space timeline is sequential. Dashboard stats always fetches `/v1/stats` plus `/v1/timeline?view=summary`; project listing requests `/v1/worlds?limit=10000` with full world records/refs and has full-timeline fallbacks filtered client-side.
- **Recommended fix:** Add SQL keyset pagination and aggregate/COUNT queries for timeline/stats; avoid `trace.entries` aliasing; run all-space queries with bounded concurrency and merge after pagination; project world list fields, filter projects server-side, short-TTL cache stats. Add tests at realistic node counts.
- **Verification:** Confirmed all paths; severity High→Medium (PERF-6) and Medium→Low (PERF-17) merged at Medium.

#### LM-36 — Auto-consolidation on every ingest scans all nodes with O(k²) coherence work
- **Severity / status / confidence:** Medium (conditional) · CONFIRMED · High
- **Sources:** PERF-7
- **References:** `src/core/engine/ingest_engine.ts:207-211,223-237`; `src/core/memory/consolidation.ts:240-244`; `src/core/memory/pattern_detector.ts:67-82,120-148`; `src/core/create_memory.ts:221`; `src/server/config.ts:114`; `src/core/migration/legacy_mapper.ts:123`
- **Verified issue:** With `enable_consolidation` enabled, every ingest passes the full `graph.node_list()` to consolidation; pattern detector's `lexical_coherence` has nested pair loops (O(k²) per group) and can iterate reflection closure repeatedly. Default is off (`enable_consolidation: false`), but server env and legacy mapper can enable it.
- **Recommended fix:** Run consolidation asynchronously/debounced over changed nodes + neighbours, maintain incremental groups by key, cap group size, and avoid full graph copies. Add scaling test when enabled.
- **Verification:** Confirmed gated behavior; severity High→Medium because default off.

#### LM-37 — Space quota triggers rescan partitions and parse `node_json` on every insert/update
- **Severity / status / confidence:** Medium (conditional on quota row) · CONFIRMED · High
- **Sources:** PERF-8
- **References:** `src/stores/sqlite/migrations.ts:106-123`; `src/core/create_memory.ts:641-649`
- **Verified issue:** Quota triggers evaluate `count(*)` and `json_type(node_json,'$.vectors.semantic')='array'` over the partition when a `space_quotas` row exists; `getSpaceQuota` repeats similar scans. Bulk ingest becomes O(I×(N+I)) row reads and JSON type extraction.
- **Recommended fix:** Maintain an incremental usage table/trigger counters, add stored `has_embedding` column with index, avoid `json_type` scans; test quota enforcement on bulk insert.
- **Verification:** Confirmed trigger SQL; severity High→Medium because opt-in quota-gated.

#### LM-38 — `applyImportPlan` takes full graph snapshots and scans world lists in nested loops
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** PERF-10
- **References:** `src/core/create_memory.ts:728-731,753-776,782-785,926-931`
- **Verified issue:** Every import copies full node/edge/world/entity lists into Sets before applying; world resolution repeatedly calls `world_list().find(...)` inside pending-world loops (O(W²)) and per-node fallback loops (O(N×W)); delta computation at end rescans all graph lists even though created IDs were tracked during import.
- **Recommended fix:** Build `Map<id,World>`/`Map<connectorKey,World>` once, resolve by map, derive deltas from already tracked sets, and drop pre-snapshots except what edge dedupe requires.
- **Verification:** Confirmed nested scans and redundant snapshots.

#### LM-39 — Retention and erasure gaps for audit/sketch logs and memory records
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** PERF-12, SEC-16
- **References:** `src/stores/sqlite/sqlite_store.ts:264-283,435-452,454-480`; `src/core/create_memory.ts:663,993-997`; `src/stores/sqlite/schema.sql:176-205`; `src/server/routes/manage_project_memory.ts:8`; `src/mcp/tools/manage_memory.ts:9-15`; `dashboard/app/api/longmemory/[...path]/route.ts:199-200`; `src/core/project/project_memory.ts:249-265`
- **Verified issue:** Every ingest writes an audit row with full diff/trace and sketch operation rows. No `DELETE`/retention exists for `audit_log`/`cold_logs`; sketch operations are only pruned when a snapshot is saved, which happens on graceful `close()` (or dimension mismatch), so crash replay replays the full operation log. Memory/asset APIs are archive/supersession-only, dashboard returns 405 for DELETE/PATCH, and no privileged purge/erasure path exists; audit history persists indefinitely.
- **Recommended fix:** Add TTL/size retention for audit/cold/sketch logs, periodically snapshot/prune sketches (every K ops/timer), store compact audit payloads, document retention/immutability, and provide a privileged audited purge/erasure path where required.
- **Verification:** Confirmed via grep/read; merged PERF-12 Medium + SEC-16 Low.

#### LM-40 — `runDecay` copies, filters and sorts all nodes on every batch
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** PERF-18
- **References:** `src/core/create_memory.ts:941-978`
- **Verified issue:** Each decay batch calls `engine.graph.node_list()`, filters by world/cursor, sorts all candidates, slices `limit`, and computes completion from full candidate count. A full pass across batches is O((N/limit)·N log N); `limit` is capped at 10,000.
- **Recommended fix:** Keyset-paginate from SQLite (`node_id > ? ORDER BY node_id LIMIT ?`) with world filter and avoid sorting when cursor provided; persist batch in one transaction (already batched).
- **Verification:** Confirmed algorithm and cursor comparison.

#### LM-41 — Recall mode gates lack direct branch tests
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-5
- **References:** `src/core/recall/mode_gates.ts:53-57,59,87,103-107,117,141,145-146,163,171-173`; tests `src/server/control_mode.test.ts:463-496`, `src/mcp/tools/read_tools.test.ts:304-345`
- **Verified issue:** No test imports `mode_gates`; no direct tests for `privacy_level`, `source_reliability`, `worlddb_ref`, expiry/freshness/source thresholds or `secret` gating. Some denial/ranking paths are indirectly exercised through HTTP/MCP tests, hence Medium rather than High.
- **Recommended fix:** Add table-driven tests for all `can_access_node` scopes and each `can_use_in_*` gate asserting allowed/reasons/label/mode.
- **Verification:** Confirmed module logic and grep; severity High→Medium due indirect coverage.

#### LM-42 — Rate-limit, concurrency and CORS middleware are untested; server tests disable rate limiting
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-7
- **References:** `src/server/middleware/rate_limit.ts:24-42`; `src/server/middleware/concurrency.ts:22-31`; `src/server/middleware/cors.ts:18-33`; `src/server/app.ts:154-155,191-194`; `src/server/control_mode.test.ts:35` (and 7 other server tests)
- **Verified issue:** No test references `fixed_window_rate_limiter`, `concurrency_limiter` or `apply_cors`; all eight server test configs disable rate limiting. 429/retry-after, bucket eviction/window rollover, `server_busy` 503, release idempotency and CORS preflight are unverified despite injected clock support.
- **Recommended fix:** Add fake-clock unit tests for limiter/concurrency and app-level tests with rate limiting and configured origins; assert status/codes/headers and recovery.
- **Verification:** Confirmed middleware implementations, test configs and grep.

#### LM-43 — HTTP error paths (413, malformed JSON 400, route 404, 405) are untested
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-8
- **References:** `src/server/app.ts:106-121,210-216`; `src/server/control_mode.test.ts:346,470-471`
- **Verified issue:** No tests for payload too large, invalid JSON, route-not-found 404 or method-not-allowed 405; some 400/404 assertions exist in control-mode tests (corrected from report). Serialization/body-limit regressions would pass.
- **Recommended fix:** Add tests asserting status, `error.code`, `allow` header and body-limit behavior for each error path.
- **Verification:** Confirmed by app read and grep.

#### LM-44 — Dashboard compatibility/proxy route has no route-level tests
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-9
- **References:** `dashboard/app/api/longmemory/[...path]/route.ts:92-211,221-238`; `dashboard/lib/proxy_path.test.mjs:1-37`; `dashboard/package.json:10`; `.github/workflows/ci.yml:44`
- **Verified issue:** The compatibility handler has roughly 15 branches (method/route rewrites, 400/405/409 responses) and injects auth headers, but only `safe_proxy_segments`/`proxy_target_allowed` helpers are tested. Dashboard tests are not run by CI. Regressions in route rewriting/error mapping/auth headers are unobserved.
- **Recommended fix:** Add route tests with a fake upstream (`LONGMEMORY_API_URL`) covering each branch, method/allowlist rejection, header injection and malformed paths; run `npm --prefix dashboard test` in CI.
- **Verification:** Confirmed route structure and test absence.

#### LM-45 — `consolidate_memories` orchestration is untested
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-10
- **References:** `src/core/memory/consolidation.ts:240`; `src/core/engine/ingest_engine.ts:224`; `src/core/memory/consolidation_permission.test.ts:18`; `src/core/create_memory.ts:366`
- **Verified issue:** Only `combine_source_permissions` is tested. No test calls `consolidate_memories`; consolidation is off by default and `enable_consolidation` never set in tests. Permission combination, source supersession, provenance, edge rewiring and world placement are unverified (and LM-28/30 defects exist).
- **Recommended fix:** Add end-to-end consolidation tests with deterministic clocks and fixed inputs covering idempotency, permissions, source supersession, provenance, edge rewiring and world membership; enable option explicitly.
- **Verification:** Confirmed exports/call sites and grep.

#### LM-46 — Startup integrity checking has no assertions
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-12
- **References:** `src/stores/sqlite/sqlite_store.ts:77-79`; `src/stores/sqlite/integrity.ts:41-156`; `src/core/create_memory.ts:300`
- **Verified issue:** `startup_integrity_report` is computed in every SQLite test (check enabled) but never asserted. `quick_check`, node hash/id verification, dangling-edge detection and sketch validation can regress silently.
- **Recommended fix:** Add tests corrupting node hashes/IDs, dangling edges and sketches; assert `ok === false` and specific issue codes; test `startup_integrity_check: false`.
- **Verification:** Confirmed code and absence of test references.

#### LM-47 — `shutdown.test.ts` can hang on startup failure and its port probe races
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-14
- **References:** `src/server/shutdown.test.ts:27-34,49,53,66-82,84-103`
- **Verified issue:** `listening` promise is only resolved from child stdout and has no reject path on child exit/error; tests have no timeout and await `listening`, so a startup failure hangs forever. `free_port` closes a probe socket before spawning, leaving a TOCTOU window; the 10-second child wait is only after `listening`.
- **Recommended fix:** Bind port 0 and report assigned port, or reject `listening` on `exit`/`error` and surface stderr; add per-test timeouts.
- **Verification:** Read test in full.

#### LM-48 — No coverage measurement or threshold exists
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-15
- **References:** `package.json:49,83-91`; `.github/workflows/ci.yml:44`
- **Verified issue:** No `c8`/`nyc` or `--experimental-test-coverage`; no coverage collection, reporting or gate in CI. Given broad untested modules, coverage erosion is invisible.
- **Recommended fix:** Add coverage instrumentation, publish summaries/artifacts, enforce directory/security-critical floors (initially informational then ratcheting), and include dashboard/Python/SDK coverage where feasible.
- **Verification:** Confirmed scripts/dependencies/workflows.

#### LM-49 — Python SDK, VS Code extension and n8n node have no tests; Python check skips without interpreter
- **Severity / status / confidence:** Medium · CONFIRMED · High
- **Sources:** TEST-16
- **References:** `tools/check-python-sdk.mjs:58-64`; `apps/vscode-extension/package.json:322-328`; `packages/longmemory-py`; `integrations/n8n-nodes-longmemory/package.json:21-25`
- **Verified issue:** `check-python-sdk` only runs `py_compile` and prints a warning/skips when no Python interpreter exists. VS Code extension has no test script/files; n8n node only build/dev/lint with no tests. No functional tests cover these client surfaces.
- **Recommended fix:** Add `pytest` against a mock/local server for Python client; extract/test extension pure logic; add n8n node execute tests; make `sdk:python:check` fail under CI if no interpreter.
- **Verification:** Confirmed script, manifests and tree listings.

### Low and Info

#### LM-50 — Core imports concrete `default_connector_registry` singleton
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** ARCH-7
- **References:** `src/core/project/project_memory.ts:24,147`; `src/connectors/registry.ts:16-28,100`; `package.json:92-101`
- **Verified issue:** `core/project/project_memory` imports the concrete registry singleton; `registry.ts` eagerly imports all connector implementations. This inverts layering and eagerly loads connectors. The original claim that minimal installs can omit PDF/cloud deps is unsupported—they are regular dependencies.
- **Recommended fix:** Require/inject the registry at composition entry points (`server`, `cli`, `mcp/runtime`), move the default singleton to an entry-point module.
- **Verification:** Confirmed import graph and manifest; downgraded Medium→Low.

#### LM-51 — Tool inventories, versions, phase strings and docs are duplicated/stale
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** ARCH-9, ARCH-14
- **References:** `src/mcp/security/tool_allowlist.ts:16-33`; `src/mcp/mcp_server.ts:53,58-75,80-82`; `src/core/create_memory.ts:999`; `ARCHITECTURE.md:46`; `package.json:3`; `dashboard/package.json:3`; `apps/vscode-extension/package.json:5`; `integrations/n8n-nodes-longmemory/package.json:3`; `packages/longmemory-py/pyproject.toml:19`; `tools/check-integrations.mjs:685`; `tools/check-python-sdk.mjs:28`
- **Verified issue:** Tool allowlist and server map are separate hand-maintained lists (currently both 16) with a cast masking mismatch. `mcp_server_version` is `0.0.0-phase.27`; status phase is hardcoded; manifests report `2.1.4`, `1.2.0`, `2.1.0`, `2.1.0`, `1.0.0`; architecture doc says 13 tools; no script enforces version/tool-count consistency.
- **Recommended fix:** Single typed tool registry/satisfies exhaustiveness; derive version from one source or add manifest consistency check; update docs/tool count; add `npm pack --dry-run`/release checks.
- **Verification:** Confirmed counts, constants and manifests; ARCH-9 downgraded Medium→Low.

#### LM-52 — Control DB uses a one-shot `user_version=1` schema with no incremental migration path
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** ARCH-10
- **References:** `src/control/control_db.ts:29,35-74,412-424`; contrast `src/stores/sqlite/migrations.ts:30-148`
- **Verified issue:** `control_db` reads `user_version`, rejects newer, returns early if equal, else executes full schema and bumps version. Only v1 exists today, so no current breakage, but the first schema change will require ad hoc migration or data loss.
- **Recommended fix:** Use a shared versioned migration runner with ordered incremental migrations for control DB.
- **Verification:** Confirmed both migration models; downgraded Medium→Low.

#### LM-53 — Space ID validation duplicated and control imports MCP security runtime
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** ARCH-13
- **References:** `src/control/space_catalog.ts:16-17,59-64,191-207,215-226`; `src/control/control_db.ts:30`
- **Verified issue:** Space ID regex is duplicated between control DB and space catalog with a "must match" comment; `control/space_catalog` imports `mcp_access` type and `create_tool_allowlist` runtime value from `src/mcp` (dependency inversion); partitions are encoded as `user_id` strings (legacy `:`/team guards exist).
- **Recommended fix:** Central `space_ids` module, move shared access type/allowlist to core/control-neutral module, make space boundary explicit rather than encoded string convention.
- **Verification:** Confirmed duplication/imports; guards noted.

#### LM-54 — `WorldDBAdapter` interface exists but `create_memory` hardwires `InMemoryWorldDB`
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** ARCH-15
- **References:** `src/core/create_memory.ts:57-83,331,346,921-922`; `src/core/grounding/worlddb_adapter.ts:19-24`
- **Verified issue:** `memory_config` has no `worlddb` field; `create_memory` constructs `new InMemoryWorldDB()` and persists facts through store calls. External grounding stores cannot be injected without patching core.
- **Recommended fix:** Add optional `worlddb?: WorldDBAdapter` to `memory_config`, centralize persistence/loading seam and document it.
- **Verification:** Confirmed config type and construction.

#### LM-55 — MCP HTTP transport returns raw errors and relies on loopback-only Host/Origin guard
- **Severity / status / confidence:** Low · CONFIRMED (error leakage) / PROBABLE (SDK DNS rebinding) · Medium
- **Sources:** SEC-14
- **References:** `src/mcp/transports/http.ts:38,43`; `src/server/middleware/request_guard.ts:61-65`; `src/server/config.ts:75-86`
- **Verified issue:** MCP transport returns `error.message` to clients and does not pass SDK allowed-host/origin options; Host/Origin checks in request_guard only apply to loopback binds. Exposed binds require an API key, which limits non-loopback exposure. SDK-level DNS-rebinding behavior could not be verified statically.
- **Recommended fix:** Return generic JSON-RPC errors and log details server-side; pass SDK allowed host/origin options; apply Host/Origin checks regardless of bind address.
- **Verification:** Confirmed error return and guard; SDK half explicitly unverified.

#### LM-56 — Supply-chain audit not enforced in CI (Info; lockfile exists)
- **Severity / status / confidence:** Info · CONFIRMED (framing corrected) · High
- **Sources:** SEC-17
- **References:** `package.json:83-101`; `pnpm-lock.yaml`; `.github/workflows/ci.yml`
- **Verified issue:** Runtime dependencies use caret ranges, and no audit step was observed in CI/workflows/review. Original claim that no lockfile exists is false: root `pnpm-lock.yaml` exists. No audit was run during this review.
- **Recommended fix:** Run pinned `pnpm audit`/dashboard audit with `--frozen-lockfile` in CI (advisory or gated), document supply-chain policy, review install scripts/overrides.
- **Verification:** Confirmed package.json and lockfile existence; information-only.

#### LM-57 — Duplicate ingest mutates working memory/resolver before duplicate check
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** COR-6
- **References:** `src/core/engine/ingest_engine.ts:166-205`; `src/core/engine/ingest_transaction.ts:48-77`; `src/core/memory/working_memory.ts:42-47`; `src/core/resolver/entity_resolver.ts:198-206`
- **Verified issue:** Working-memory push and entity resolution occur before deterministic-ID duplicate lookup; early `return` on duplicate does not roll back transaction (rollback only on throw). True duplicates add bounded working-memory entries/resolver updates. Original world-creation and `worlddb` pollution claims are false: world mismatch throws/rolls back and `worlddb.upsert` occurs after check.
- **Recommended fix:** Compute deterministic ID/content hash first and check existing node before side effects, or snapshot/roll back mutations on duplicate path.
- **Verification:** Confirmed early side effects; corrected impact; downgraded Medium→Low.

#### LM-58 — Explicit `vector: null` is treated as "embed" in public ingest/recall but preserved as null in import plans
- **Severity / status / confidence:** Low · CONFIRMED · Medium
- **Sources:** COR-13
- **References:** `src/core/create_memory.ts:117,196-200,461,531,725`; `src/core/connectors/source_event.ts:86-87`; `src/core/grounding/exocortex.ts:71-84`
- **Verified issue:** `event.vector ?? await embed(...)` and `query.vector ?? await embed(...)` treat `null` like `undefined`, while `applyImportPlan` uses `node.vector !== undefined ? node.vector : await embed(...)`, preserving explicit null. Null semantics are inconsistent/ambiguous across APIs.
- **Recommended fix:** Document and enforce one rule (recommended: `undefined` auto-embed, `null` explicit none), update ingest/recall types/docs and add provider-call-count tests.
- **Verification:** Confirmed conditional operators; intent ambiguous.

#### LM-59 — `getStats().grounded_facts` counts exocortex nodes, not grounded facts
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** COR-14
- **References:** `src/core/create_memory.ts:340-346,492-495,610-618`; `src/core/grounding/exocortex.ts:46-85`; `src/core/memory/consolidation.ts:184,216`; `docs/sqlite.md:75`
- **Verified issue:** Stat filters graph nodes with `world.zone === 'exocortex'`, whereas actual grounded facts live in the SQLite `grounded_facts` table/WorldDB. Derived/import exocortex nodes or unrepresented facts yield wrong counts.
- **Recommended fix:** Count WorldDB facts via adapter or rename stat to `exocortex_nodes` and expose a separate `grounded_facts` count.
- **Verification:** Confirmed mismatch; no quota depends on stat.

#### LM-60 — Connector retry catches all errors including abort and lacks post-loop abort check
- **Severity / status / confidence:** Low · PROBABLE · Medium
- **Sources:** COR-15
- **References:** `src/core/connectors/connector_ingest.ts:72-75,95-116,146,177-184`; `src/connectors/adapter_connector.ts:90-93,104-112`; `src/core/create_memory.ts:196`
- **Verified issue:** Blanket `catch (error)` retries any error, records it as failure and never rethrows on `signal.aborted`/AbortError; there is no abort check after the loop or in adapter deleted synthesis. Map/apply/transform do not receive the signal, so the original claim that abort during those awaits is retried is inaccurate; typical aborts propagate at generator/line 97.
- **Recommended fix:** Rethrow immediately when aborted/AbortError, retry only transient operational errors, add `throwIfAborted()` after loop and before deleted synthesis; add abort-timing tests.
- **Verification:** Confirmed underlying gaps; trigger corrected; status PROBABLE.

#### LM-61 — SQLite writes duplicated payload columns/table that are never read
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** PERF-11
- **References:** `src/stores/sqlite/sqlite_store.ts:99-150`; `src/stores/sqlite/schema.sql:26-27,48-53,166-174`
- **Verified issue:** `content_json`, `facets_json` and `memory_contracts.contract_json` are written on ingest but grep finds no runtime SELECTs; vectors are not duplicated (only `node_json`). Extra serialization/rows/write amplification is modest but unnecessary.
- **Recommended fix:** Stop writing or migrate/drop unused columns/table; keep only indexed/queried projections.
- **Verification:** Confirmed write-only usage by grep; downgraded Medium→Low.

#### LM-62 — Remaining unbounded process state (project cache, rate-limit buckets, integrity issues)
- **Severity / status / confidence:** Low · CONFIRMED · Medium
- **Sources:** PERF-14
- **References:** `src/mcp/runtime.ts:63-89,107,269-298`; `src/server/middleware/rate_limit.ts:22-23,38-42`; `src/stores/sqlite/sqlite_store.ts:59,164-167,467-470`; `src/server/app.ts:172`
- **Verified issue:** `mcp_project_cache` has no eviction/TTL in control mode; rate-limit bucket map prunes only above 10k and after throwing, effectively capped near 10k; `runtime_issues` grows on corrupt rows without cap. Downgraded because only project cache is meaningfully unbounded for normal workloads.
- **Recommended fix:** Bounded LRU/TTL for project cache with idle close; periodic rate-limit prune; cap runtime issue log with dropped count.
- **Verification:** Confirmed structures; downgraded Medium→Low.

#### LM-63 — All-space recall can exceed token budget and runs spaces sequentially
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** PERF-15
- **References:** `src/mcp/tools/read_scope.ts:34-36,103-170`; `src/mcp/tools/recall.ts:120,141-175`; `src/server/routes/recall.ts:83-105`
- **Verified issue:** Per-space budget allocation floors at 64 tokens regardless of total; merged result reports original budget and `within_budget` without rechecking total, allowing up to `64×S` overrun. Loops run sequentially. Corrected note: MCP `recall_k` bounds candidates, not guaranteed returned items.
- **Recommended fix:** Allocate within total without fixed floor ignoring budget, compute `within_budget` on merged total, run spaces with bounded concurrency.
- **Verification:** Confirmed allocation and merge; downgraded Medium→Low.

#### LM-64 — Export does N+1 node lookups; audit index mismatch; unused hostile `strict_candidates` query
- **Severity / status / confidence:** Low · CONFIRMED (one nuance) · High
- **Sources:** PERF-19
- **References:** `src/core/create_memory.ts:650-677`; `src/stores/sqlite/schema.sql:176-186,227`; `src/stores/sqlite/queries.ts:33-56`; `src/stores/sqlite/sqlite_store.ts:324-338`
- **Verified issue:** Export page validates permissions by calling a point `find_node` and `JSON.parse` per affected node ID (up to ~1001 per page), rather than batch loading. Audit query orders by `audit_id` (rowid PK, no sort) but lacks `(tenant_id,user_id,audit_id)` index and may scan many rows across tenants. `strict_candidates` uses JSON extraction + correlated `OR NOT EXISTS` and is never called.
- **Recommended fix:** Batch-load nodes per page with `IN (...)`/temp table and cache parsed rows; add `idx_audit_scope_id (tenant_id,user_id,audit_id)`; remove or rewrite unused strict-candidates query.
- **Verification:** Confirmed N+1 and dead query; corrected "must sort" claim.

#### LM-65 — Benchmark/release gates are quality-only; smoke fixture is tiny and embedding-free
- **Severity / status / confidence:** Low · PROBABLE · High
- **Sources:** PERF-20
- **References:** `benchmarks/src/config.ts:35-40`; `benchmarks/src/report.ts:137-152`; `package.json:52,81`; `Makefile:31-35`; `benchmarks/runs/ci-smoke/report.md:43-51,57,67`; `.github/workflows/ci.yml:29-46`
- **Verified issue:** Benchmark gates only assert completion/stale leakage/failed questions/hit@5/answer accuracy; no latency, memory, query-count or size budgets. CI smoke uses 11 questions with no embeddings (`p50 1.2ms`, `p95 4.7ms`), so O(N) recall/timeline regressions pass. Original claim "no CI workflow exists" is false: `ci.yml` runs `release:check` including `bench:ci`.
- **Recommended fix:** Add deterministic scaling fixtures (e.g. 10k/100k nodes/edges with embeddings) and enforce p95 latency, RSS, query-count and response-size budgets in gates; run in CI; document the benchmark schema.
- **Verification:** Confirmed gate code/fixture; CI existence corrected; status PROBABLE/Low.

#### LM-66 — Some guard-regression tests use overly broad alternation regexes
- **Severity / status / confidence:** Low · PROBABLE · Medium
- **Sources:** TEST-13
- **References:** `src/core/project/project_memory.test.ts:40-43`; `src/mcp/tools/write_tools.test.ts:208`; `src/server/mcp_spaces.test.ts:177-180`
- **Verified issue:** `/read-only|project_not_found/` in `project_memory.test.ts` could pass for an unrelated SQLite read-only error if the intended guard is bypassed; lines 44-46 partially mitigate by checking no worlds created. The other two alternations represent valid refusal/401 outcomes and were overstated in the original report.
- **Recommended fix:** Assert the specific guard error code/message for the project-memory test, using a stub that fails if a write is attempted; optionally tighten other assertions.
- **Verification:** Confirmed regexes; corrected scope; downgraded Medium→Low/PROBABLE.

#### LM-67 — No test covers two OS processes writing one SQLite database
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** TEST-17
- **References:** `src/stores/sqlite/sqlite_store.ts:66-76`; `src/server/shutdown.test.ts:16,49`; `src/core/project/project_memory.test.ts:306-309`; `src/server/mcp_project_cache.test.ts:264`; `src/server/mcp_project_reads.test.ts:288`
- **Verified issue:** SQLite opens WAL with `busy_timeout=5000`, but only shutdown test spawns a child and never writes concurrently; all concurrency tests are in-process. Cross-process WAL locking, `SQLITE_BUSY` handling and concurrent migration startup are unverified.
- **Recommended fix:** Spawn two child processes/worker threads on one DB path with interleaved ingests/reads/migration startup and assert no corruption/lost writes.
- **Verification:** Confirmed SQLite pragmas and absence of multi-process write test.

#### LM-68 — GitHub transport pagination, truncated-tree fallback and credential header are untested
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** TEST-19
- **References:** `src/connectors/transports/github.ts:207,225-236,358-365`; `src/connectors/transports/github.test.ts:21,26-39`; `src/connectors/transports/github_rate_limit.test.ts`
- **Verified issue:** Github tests only cover path filters and rate-limit metadata; fake fetch returns `truncated:false` and no header assertions. Pagination cursor boundary, truncated tree fallback to contents walk and `authorization` header with/without env token are unverified.
- **Recommended fix:** Add tests for full-page cursor, `truncated:true` fallback, token resolution/header and absent-token behavior.
- **Verification:** Read transport and both test files.

#### LM-69 — Test files are compiled into the published package
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** TEST-20
- **References:** `tsconfig.json:32`; `package.json:33-40`; `dist/server/` listing
- **Verified issue:** `tsconfig.json` includes all `src` without excluding `**/*.test.ts`; build compiles tests into `dist/` (eight `dist/server/*.test.js` files observed), and `files` ships `dist`. Test code ships, and test compile errors break package build.
- **Recommended fix:** Add `tsconfig.build.json` excluding tests and assert `npm pack --dry-run` contains no `*.test.*`; use it for release build.
- **Verification:** Confirmed configs and dist listing.

#### LM-70 — MCP concurrency tests mutate module state and permanently register test connectors
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** TEST-21
- **References:** `src/server/mcp_project_reads.test.ts:260-283`; `src/server/mcp_sync_reports.test.ts:75-80`; `src/connectors/registry.ts:100`; `src/core/connectors/connector_registry.ts:18-40`
- **Verified issue:** Tests share module-level counters/flags, register `test_slow_docs` on the global `default_connector_registry` (no unregister API), and rely on a 500ms timer fallback. Per-file process isolation mitigates cross-file side effects, but tests remain order/timer sensitive.
- **Recommended fix:** Reset state in teardown, use explicit barriers instead of timers, inject/construct a scoped registry per test or add unregister.
- **Verification:** Confirmed tests and registry implementation.

#### LM-71 — Container health check covers only fresh volume; published image has no smoke check
- **Severity / status / confidence:** Low · CONFIRMED · High
- **Sources:** TEST-22
- **References:** `.github/workflows/docker-build.yml:53-61`; `.github/workflows/publish-docker-image.yml:45-56`
- **Verified issue:** Docker build CI starts container with no volume and curls `/health` only; publish workflow builds/pushes with no verification step. Older-schema startup, authenticated recall and MCP initialize are never proven for images.
- **Recommended fix:** Mount an older-schema data volume and run health + authenticated `/v1/recall` + MCP initialize smoke; add equivalent smoke to publish workflow before/after push.
- **Verification:** Read both workflows.

---

## 6. Prioritized Remediation Roadmap

The roadmap orders work by exploitability, data-integrity risk, CI blind spots and performance impact. It is intentionally not a rewrite plan; each item can ship as a focused PR with tests.

### Wave 0 — Immediate release blockers and security fixes (target: 0–7 days)

| Order | Findings | Action | Exit criteria |
|---:|---|---|---|
| 1 | LM-01 | Wire all test suites into required CI jobs (`pnpm test`, tools/hosts/dashboard/bench check) and make failures blocking. | CI fails if a core test fails; suite runtime measured and split if needed. |
| 2 | LM-05, LM-02 | Authenticate dashboard proxy; move `compatibility()` behind allowlist; unify permission-context builder and delegate `assert_node_readable` to `can_access_node`; enforce REST explain/worlds/stats scoping. | Table-driven scope tests pass on MCP and REST; proxied dashboard requests require caller auth; legacy proxy cannot mint API access. |
| 3 | LM-03, LM-04, LM-26 | Enforce manage-ACL on skill operations; derive agent/framework/task/team/role from authenticated identity; pass full context to `project_context`; restrict direct injection/bindings. | Cross-owner skill overwrite test fails; spoofed `agent_id`/`framework`/`task_id` cannot satisfy ACLs; direct injection requires trusted/approved asset. |
| 4 | LM-06, LM-07 | Add central SSRF/egress guard (scheme, private/meta IP, redirects, cross-origin credentials); remove process-env cloud credentials from caller-triggered sync. | Unit tests block localhost/private/metadata and redirect credential leak; control-mode writer cannot sync with server tokens. |
| 5 | LM-24, LM-25, LM-55 | Tighten audit/CLI file modes, partition/rotate/bound logs, redact secrets, return generic MCP errors and pass allowed host/origin options. | File mode tests (`0700`/`0600`), JSON redaction tests, audit persistence tests, MCP error envelope tests. |
| 6 | LM-14 | Fix publish workflow package paths/Node version or remove obsolete legacy bridge jobs. | Publish workflow dry-run/validation succeeds; Node version aligned. |

### Wave 1 — Authorization resilience, data integrity and ingest safety (target: 1–2 weeks)

| Order | Findings | Action | Exit criteria |
|---:|---|---|---|
| 7 | LM-17, LM-18 | Typed auth/not-found errors; validate/normalize HTTP `contract.source_permission`; whitelist contract fields; defensive array checks in gates. | Malformed contract yields 400, not 500/poisoned recall; 403/404 status tests pass. |
| 8 | LM-09, LM-27, LM-28, LM-30 | Fix grounds ref precedence; use replacement `valid_from` for `valid_to`; deterministic derived IDs and dedupe; commit consolidated nodes to actual world. | Explicit-ID/import grounded recall tests, temporal interval tests, repeat-consolidation idempotency and restart membership tests pass. |
| 9 | LM-29, LM-31, LM-32, LM-33 | Inject clocks and persist placement history; sort full reranked list; fix markdown key/heading handling; paginate document transport and gate deletion synthesis on complete listing. | Restart parity, rerank order, C# heading/line-shift and >10k cursor tests pass. |
| 10 | LM-08, LM-21, LM-19 | Move raw SQLite side-table operations behind `MemoryStore`; fix project contract mapping; thread CLI identity and readonly state. | No `core → stores` concrete import in `create_memory`; project contract round-trip tests; CLI identity/readonly tests. |
| 11 | LM-39, LM-12, LM-13 | Add retention/compaction for audit/sketch logs and privileged purge design; default/cap REST `k`, compact REST recall payload; batch connector cursor persistence and remove per-node explain. | Log growth bounded in soak test; REST payload regression test; sync benchmark shows cursor writes no longer quadratic. |

### Wave 2 — Verification depth and scalability (target: 2–4 weeks)

| Order | Findings | Action | Exit criteria |
|---:|---|---|---|
| 12 | LM-15, LM-16, LM-41, LM-42, LM-43, LM-45, LM-47, LM-46 | Add high-value missing tests: migration upgrade, connector path guards, mode gates, middleware, HTTP errors, consolidation orchestration, shutdown robustness, integrity corruption. | Each module has direct tests that fail when protection/logic is removed. |
| 13 | LM-44, LM-49, LM-48, LM-67, LM-68, LM-69, LM-70, LM-71 | Test dashboard route, SDK/extension/n8n, multi-process SQLite, GitHub transport; exclude tests from build; isolate global test state; add container smoke. | Dashboard/client tests in CI; no test files in packed tarball; multi-process and container upgrade smoke checks pass. |
| 14 | LM-10, LM-11, LM-34 | Bound partition/project caches; make integrity check opt-in/background; iterator candidates + top-k prefilter/index; cache adjacency/transitions; adjacency for explain. | Recall latency and RSS scaling benchmarks pass; cache eviction tests; explain endpoint checks avoid full explain fan-out. |
| 15 | LM-35, LM-36, LM-37, LM-38, LM-40 | Add SQL pagination/aggregation for timeline/stats; debounce/scoped consolidation; incremental quota counters; map-based import planning; SQL keyset decay. | Scaling fixtures enforce p95/RSS/query budgets; no full-graph scans on paginated list paths. |
| 16 | LM-50, LM-51, LM-52, LM-53, LM-54 | Layering/cleanup: inject connector registry, single tool/version source, versioned control migrations, shared space-id module, injectable WorldDB adapter. | Architecture tests/lint check dependency direction; release checks validate versions/tool count; migration tests cover control DB. |

### Wave 3 — Remaining low-risk hardening (target: 4–8 weeks)

- **LM-22** redact denied-asset diagnostics.
- **LM-23** allowlist-gate resources/prompts.
- **LM-57, LM-58, LM-59, LM-60** duplicate-ingest ordering, vector null contract, grounded-fact stat, abort propagation.
- **LM-61, LM-62, LM-63, LM-64** drop read-never columns, bound remaining state, budget-safe all-space recall, batch export lookups/add audit index/remove dead query.
- **LM-65, LM-66, LM-56** add scaling/perf gates and tighten guard assertions; enforce dependency audit in CI and keep lockfile frozen.
- **LM-20, LM-35** shared runtime/project cache across MCP/REST with request cleanup; dashboard projections.

---

## 7. Finding Disposition Index

All 90 original IDs were independently verified and mapped to consolidated findings above. No original ID is unaccounted for.

| Consolidated | Original IDs |
|---|---|
| LM-01 | TEST-1, TEST-6, TEST-18 |
| LM-02 | ARCH-1, SEC-3, SEC-13, SEC-15, COR-1, COR-2 |
| LM-03 | SEC-1 |
| LM-04 | SEC-2, SEC-6, ARCH-6 |
| LM-05 | ARCH-5, SEC-7 |
| LM-06 | SEC-4 |
| LM-07 | SEC-5 |
| LM-08 | ARCH-2 |
| LM-09 | COR-3 |
| LM-10 | PERF-1 |
| LM-11 | PERF-2, PERF-4 |
| LM-12 | PERF-3 |
| LM-13 | PERF-9 |
| LM-14 | TEST-2 |
| LM-15 | TEST-3 |
| LM-16 | TEST-4 |
| LM-17 | ARCH-3 |
| LM-18 | ARCH-4, COR-10 |
| LM-19 | ARCH-8 |
| LM-20 | ARCH-11, PERF-16 |
| LM-21 | ARCH-12 |
| LM-22 | SEC-8 |
| LM-23 | SEC-9 |
| LM-24 | SEC-10, PERF-13, TEST-11 |
| LM-25 | SEC-11 |
| LM-26 | SEC-12 |
| LM-27 | COR-4 |
| LM-28 | COR-5 |
| LM-29 | COR-7, COR-16 |
| LM-30 | COR-8 |
| LM-31 | COR-9 |
| LM-32 | COR-11 |
| LM-33 | COR-12 |
| LM-34 | PERF-5 |
| LM-35 | PERF-6, PERF-17 |
| LM-36 | PERF-7 |
| LM-37 | PERF-8 |
| LM-38 | PERF-10 |
| LM-39 | PERF-12, SEC-16 |
| LM-40 | PERF-18 |
| LM-41 | TEST-5 |
| LM-42 | TEST-7 |
| LM-43 | TEST-8 |
| LM-44 | TEST-9 |
| LM-45 | TEST-10 |
| LM-46 | TEST-12 |
| LM-47 | TEST-14 |
| LM-48 | TEST-15 |
| LM-49 | TEST-16 |
| LM-50 | ARCH-7 |
| LM-51 | ARCH-9, ARCH-14 |
| LM-52 | ARCH-10 |
| LM-53 | ARCH-13 |
| LM-54 | ARCH-15 |
| LM-55 | SEC-14 |
| LM-56 | SEC-17 |
| LM-57 | COR-6 |
| LM-58 | COR-13 |
| LM-59 | COR-14 |
| LM-60 | COR-15 |
| LM-61 | PERF-11 |
| LM-62 | PERF-14 |
| LM-63 | PERF-15 |
| LM-64 | PERF-19 |
| LM-65 | PERF-20 |
| LM-66 | TEST-13 |
| LM-67 | TEST-17 |
| LM-68 | TEST-19 |
| LM-69 | TEST-20 |
| LM-70 | TEST-21 |
| LM-71 | TEST-22 |

---

*End of audit.*
