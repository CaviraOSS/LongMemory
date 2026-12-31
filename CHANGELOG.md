<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ----------------------------------------------------------
 file  : CHANGELOG.md
 usage : records the complete OpenMemory-to-LongMemory project history
-->

# Changelog

All notable changes to LongMemory are documented here. The current project
follows Semantic Versioning. The archived pre-rewrite releases are retained at
the end of this file for historical context.

## [Unreleased]

### Fixed

- `longmemory timeline` with no target, or with the current project ID, lists the
  project history instead of searching memory text for the project ID and
  returning no entries.
- Ingest no longer grounds a memory to an external fact that only shares words
  with it. Without a `grounding_ref`, a fact is attached only when it states
  every claim of the memory. Before, one common word such as "the" was enough
  for an unrelated claim to pass strict and world-grounded recall.
- The Docker image builds again. The Dockerfile now copies `tsconfig.build.json`,
  which `pnpm build` has needed since 2.1.5.
- A first open of a SQLite database now creates its parent directory. A fresh
  install failed with "Cannot open database because the directory does not exist"
  because the default `.longmemory/project.db` directory was never created.
- GitHub sync stores later changes to an issue, pull request, release or
  repository. An edited body was reported as unchanged, and a new comment or
  a changed open issue count failed with "refusing identity or scope change"
  on every later sync.
- Associative recall matches the singular and plural of words such as
  cookie/cookies, movie/movies, family/families and reply/replies. "apply" no
  longer matches "app".
- Claim extraction keeps file names, domains and URLs such as `Node.js` or
  `config.yaml` whole instead of splitting them at the period.
- HTML documents no longer store the source of `script`, `style` and
  `noscript` elements as text.
- Text from web pages and HTML files has its HTML entities decoded.
- `longmemory port --from claude-code` leaves out subagent transcripts. They
  carry the ID of the session that started them, so one replaced the user's
  conversation in Chat Memory and later imports failed with "session is already
  imported".

### AI API embeddings

- Added an `aiapi-network` embedding provider for [AI API (aiapi.network)](https://aiapi.network) (`AI_API_KEY`, default model `text-embedding-3-large`) that sends batches in one request.

### Recall response size

- MCP recall supports optional `k` (1–1000) to cap candidate hits and
  `verbose: true` for full records and complete diagnostic traces without raw
  vectors, preserving the compact default response shape.
- CLI recall supports `--brief` for concise JSON and `--full` for its existing
  detailed structure. CLI recall omits vectors by default unless
  `--include-vectors` is passed.
- CLI hits include observation dates; CLI and MCP share vector stripping helpers.

### Migration and embedding configuration

- Registered the documented `longmemory migrate` CLI command (`--from`, `--to`,
  `--report`, `--overwrite`) and threaded configured embedding providers and
  dimensions into legacy migration instead of defaulting to deterministic
  vectors.
- Added `--overwrite` support to `longmemory migrate` and destination cleanup
  (removing the existing SQLite file plus `-wal`/`-shm` sidecars after source
  validation) so callers can explicitly replace an existing non-empty
  destination database; without `--overwrite`, existing destinations continue
  to be rejected with a clear message.
- Kept post-migration verification and Hydrograph backup inspection read-only
  so verification does not rewrite persisted sketch dimensions, and mapped
  legacy project/world identifiers into native LongMemory project document
  worlds for project-scoped MCP recall.
- Forwarded `LONGMEMORY_EMBEDDING_FALLBACK`, timeout/retry settings, and
  `LONGMEMORY_OPENAI_BASE_URL` / `LONGMEMORY_OPENAI_EMBEDDING_MODEL` through
  `docker-compose.yml`.
- **Breaking behavior change (`LONGMEMORY_EMBEDDING_FALLBACK`):** setting
  `LONGMEMORY_EMBEDDING_FALLBACK` (or `OM_EMBEDDING_FALLBACK`) to an explicit
  empty or whitespace-only value (for example `LONGMEMORY_EMBEDDING_FALLBACK=`)
  now disables fallback (`[]`) so provider outages fail closed instead of
  silently falling back to `synthetic`. Leaving the variable unset continues to
  default to `synthetic`. Existing `.env` or Compose deployments that leave
  `LONGMEMORY_EMBEDDING_FALLBACK=` blank while expecting synthetic fallback
  should unset it or set `LONGMEMORY_EMBEDDING_FALLBACK=synthetic`.

### Integrations

- Added `longmemory connect`: an interactive picker that writes the LongMemory
  MCP entry into a host's configuration for you (Cursor, VS Code, Zed, Kiro,
  Trae, Roo Code, Qoder, Warp, JetBrains Junie, Droid, Amp, Crush, Cline,
  Copilot CLI, Claude Desktop, Amazon Q CLI, Firebase Studio, Goose, and
  OpenHands), preserving existing settings and other servers, or prints the one
  manual command for hosts that register through their own CLI. Runs headless
  with `--yes`, `--list`, `--scope`, and `--print`, and works through
  `npx -y longmemory@latest connect` with nothing installed.

- The README integration catalog is section 2, right after the quick start,
  and shows every integration as a boxed card with its logo, host name,
  install step, and mechanism badges.
- Every MCP configuration pack now starts the server through
  `npx -y longmemory@latest mcp --project current`, so no host needs the CLI
  installed globally. Swap the entry to `longmemory mcp --project current`
  after `npm install --global longmemory` for faster startup.
- LongMemory now ships MCP configuration packs for Qoder, Hermes Agent, Zed,
  Goose, Kiro, Trae, Roo Code, Amazon Q Developer CLI, Claude Desktop, Warp,
  JetBrains Junie, OpenHands, Droid (Factory), Amp (Sourcegraph), Crush
  (Charm), GitHub Copilot CLI, and Firebase Studio, plus setup notes for
  Augment Code, Replit, Google Jules, AnythingLLM, Visual Studio 2026,
  Open WebUI, Raycast, Bolt.new, and Lovable.
- Added a Command Code integration (`integrations/commandcode-longmemory`):
  the shared skill works with Command Code's Agent Skills support, plus a
  stdio MCP template and install guide.

## [2.1.6] - 2026-12-24

### Security

- Hardened the dashboard proxy against path-normalization bypasses: reject
  `.`/`..` segments before and after URL construction and require a caller
  bearer token on every proxied request.
- Required `LONGMEMORY_API_KEY` for wildcard IPv6 binds (`::`); only true
  loopback hosts (`127.x.x.x`, `localhost`, `::1`) are exempt from exposure
  checks.

## [2.1.5] - 2026-12-22

### Audit remediation

Closed all 71 findings from an independent security, correctness,
architecture, performance, and test audit.

- Unified authorization and permission scoping across MCP and REST for
  recall, explain, timeline, worlds, stats, entities, and space export;
  filtered graph edges and stripped embedding vectors from responses; added
  REST recall result compaction, default/capped limits, and trace caps.
- Prevented identity and scope spoofing across MCP resources, tools, project
  context, and REST ingest; added strict ingest contract and metadata field
  validation, pinned project/world enforcement, and typed 403/404 errors
  instead of string-matched 500s.
- Hardened project memory and asset governance: complete ACL checks for
  skills and assets, task/agent/framework-aware access, owner/approval checks
  for direct injection, redacted loadout diagnostics, and provenance marking
  for untrusted content.
- Hardened the connector trust boundary: outbound SSRF/private-network
  validation with per-redirect checks, cross-origin auth/header stripping,
  response-size limits, opt-in ambient cloud credentials for caller-triggered
  sync, filesystem/document path guards, stable markdown section keys,
  offset-based pagination, and abort propagation.
- Fixed core correctness issues: deterministic consolidation and dedupe,
  supersedes/grounds handling, placement-history persistence, migration 8
  JSON guards, corrupt-row pagination and recovery reporting, grounded recall
  bounds, associative recall ordering, and scoped statistics.
- Reduced hot-path cost and state growth: shared request project caches with
  bounded TTL/LRU eviction and runtime cleanup, bounded recall token budgets
  and scoped stats queries, chunked SQLite `IN` lists, N+1 reduction, bounded
  runtime issue and MCP audit buffers, and rate-limit bucket pruning.
- Hardened MCP and dashboard boundaries: resource/prompt allowlist gating,
  quotas and audit log file modes/bounded async writes, generic transport
  errors with host validation, dashboard proxy caller authentication and
  allowlist-before-routing validation.
- Improved CLI safety: secure `0700`/`0600` local config permissions, secret
  redaction in JSON output, consistent identity propagation, and read-only
  dry-run sync.
- Expanded release/tooling guardrails: build-output exclusions, coverage and
  release package checks, dependency audits, benchmark gates, container smoke
  checks, and regression tests across core, server, MCP, connectors, project,
  CLI, dashboard, and SDK integration surfaces.

### Fixes

- Fixed GitHub file and directory listings repeating the first page. Invalid
  offsets and ambiguous mixed listing cursors now raise `invalid_cursor`.

## [2.1.4] - 2026-12-22

### Security

- Cleared every reported dependency advisory (`pnpm audit`: 153 → 0, and
  `pnpm audit --prod`: 99 → 0).
- Bumped `@modelcontextprotocol/sdk` to `^1.32.0` (six advisories, including
  server bearer-auth and HTTP transport issues), `zod` to `^4.6.6` (unbounded
  memory use while validating oversized constants), and `mammoth` to `^1.12.3`
  (ReDoS in the style-map tokenizer).
- Pinned patched transitive versions through pnpm `overrides` in
  `pnpm-workspace.yaml` for `proxy-addr`, `cross-spawn`, `body-parser`,
  `fast-uri`, `hono`, `@hono/node-server`, `ip-address`, `qs`, `semver`,
  `@xmldom/xmldom`, `lodash`, `tar`, `ws`, `uuid`, `glob`, `minimatch`,
  `brace-expansion`, `axios`, `follow-redirects`, `form-data`, `handlebars`,
  `js-yaml`, `markdown-it`, `stream-json`, `undici`, `parse5`, `css-what`,
  `@azure/msal-node`, and `esbuild`.
- Fixed seven code-level advisories:
  - The dashboard proxy validates normalized path segments and the final
    upstream URL, so `..` segments cannot escape `/v1` while the server API key
    is attached.
  - Entity records store a digest of context tokens instead of memory text, and
    entity reads return neither context tokens nor drift context.
  - Recall and explain enforce each asset's visibility and ACL, so teammates
    cannot read private or denied assets from a shared project.
  - Consolidation inherits the strictest source permission instead of emitting
    unrestricted nodes, and consolidations that span privacy scopes are
    readable by nobody.
  - `longmemory serve` re-runs the API-key exposure guard after `--host` and
    `--mcp-http` overrides.
  - `::` and other wildcard binds are no longer classified as loopback, so they
    require an API key.
  - The HTTP server rejects unexpected `Host` headers on loopback binds and
    cross-site `Origin` headers unless the origin is configured.

### AssetFeed embeddings

- Added an `assetfeed` embedding provider (`ASSETFEED_API_KEY`) that batches up to 64 inputs per request and sends query/document input types.

### Dashboard documentation

- Clarified that dashboard chat assembles answers locally from retrieved memories
  without calling a chat LLM, and corrected its backend error message to port 7331.

### Python SDK and package registry migration

- Added `packages/longmemory-py`, a zero-runtime-dependency Python HTTP client
  for the self-hosted LongMemory service.
- Added synchronous `LongMemory` and asynchronous `AsyncLongMemory` clients.
- Added typed convenience methods for health, ingest, recall, explain, worlds,
  entities, timeline, statistics, runtime information, and arbitrary API calls.
- Added structured `LongMemoryError` and `LongMemoryConnectionError` failures
  that preserve API status, error code, and response metadata.
- Kept the Hydrograph engine in TypeScript. The Python package is intentionally
  a transport client and does not duplicate persistence, retrieval, temporal,
  lifecycle, or governance logic.
- Selected the PyPI distribution name `longmemory-sdk` because the unrelated
  `longmemory` project name is already registered by another organization. The
  Python import remains `from longmemory import LongMemory`.
- Added a deprecated `openmemory-py` compatibility distribution that depends on
  `longmemory-sdk` and forwards the former Python import namespace.
- Added a deprecated `openmemory-js` npm bridge that depends on and re-exports
  `longmemory`, while forwarding the former `opm` command to the new CLI.
- Added migration documentation for npm and PyPI users moving from the former
  package names.
- Expanded package publication automation for npm, PyPI, n8n, VS Code, and
  compatibility bridge releases.

### Registry status

- Reserved `longmemory` as the primary npm package name.
- Preserved the existing `openmemory-js` npm channel as a migration bridge for
  users of the former JavaScript package.
- Preserved the existing `openmemory-py` PyPI channel as a migration bridge for
  users of the former Python package.
- Did not claim the unrelated `longmemory` PyPI project. New Python installs use
  `longmemory-sdk`.

### Fixes

- The filesystem connector's `follow_symlinks` option follows symbolic links:
  linked files are listed and fetched, linked directories are walked, and a
  link back to an enclosing directory is skipped. Before, every link was
  skipped even with the option on.
- RSS, Atom and sitemap connectors decode numeric character references
  (`&#039;`, `&#x2014;`) and `&apos;` in titles, links and summaries, which were
  shown as written.
- A REST connector that reads a total (`total_path`) or item size (`fields.size`)
  of 0 reports 0 instead of null, so an empty collection or a zero-byte item is
  no longer shown as unknown.
- A path parameter of the HTTP API whose percent escape does not decode, such as
  `/v1/explain/%E0%A4%A`, is answered with a 400 `validation_error` instead of
  a 500 `internal_error`.
- Updated dashboard dependencies to address reported vulnerabilities and enabled
  trusted npm publishing with an npm-only manual release option.
- The dashboard retrieves filtered pages for Memories, activity, and top
  memories, and retrieves compact summaries for statistics and the sector
  timeline instead of downloading complete timeline responses.

- In control mode (`LONGMEMORY_CONTROL_DB`), the project state an MCP write
  builds for a personal or team space is kept for later MCP requests into
  that space, so a `longmemory_ingest` without `project_id` no longer replays
  its whole project on every request. Reads, a viewer's included, use the kept
  state once a write has built it and build their own per request until then.
  The kept state includes the connectors `longmemory_sync_connector` links and
  their cursors, so a repeat sync in control mode reports the items it already
  imported as unchanged instead of importing them again, as legacy mode does.
  Each request still authenticates its token and checks its spaces. The new
  `mcp_project_cache` export and the optional `project_cache` option of
  `mcp_runtime` and `create_longmemory_mcp` let other hosts share project
  state between their runtimes.
- Two writes to one project at the same time, such as two MCP calls, could
  each read the project's state before the other finished, so the kept
  summary, decisions and tasks could differ from what a restarted server
  reports. Writes to one project's state now run one at a time. An event
  ingest takes its place in call order and computes its embedding while it
  waits, so simultaneous saves still embed in parallel. Creating a skill,
  registering an asset and the asset a sync registers do the same, since their
  text comes from the call's input or the sync's link, so a save made
  meanwhile does not wait for their embeddings. Binding or archiving a skill,
  governing an asset and importing a session embed in their turn, since their
  text comes from the stored skill or asset or depends on the project's
  sessions. Creating a skill whose asset fails to embed no longer stores the
  skill without its asset. The new `embedImportContent` and the optional
  `vector` of a planned node let a caller embed before it builds an import
  plan. A connector sync fetches and imports its source outside that queue and
  waits only to record what it wrote, so saves during a sync do not wait for
  it; syncs through one connector run one at a time, in call order. An
  implementation of the `long_memory` interface outside this package must add
  `embedImportContent`, which a project manager calls for every event ingest.
- A connector sync that failed part way, after the store applied some of its
  items and the connector's cursor advanced past them, left those items out of
  the project state a server keeps, so `longmemory_code_graph` and
  `longmemory_report_conflicts` missed them until a restart and the next sync
  skipped them as unchanged. The sync now records what the store applied
  before it reports the error.
- Two overlapping first `longmemory_sync_connector` calls for one connector
  could link it twice, listing it twice in `linked_sources`. The tool now
  uses the new `linkSourceIfAbsent`, so both calls succeed and link it once.
- A project's state kept every connector sync report with the import plans
  of every item the sync mapped, so a server that keeps project state, such
  as legacy-mode MCP, grew with each `longmemory_sync_connector` call, dry
  runs included. The state now keeps only each connector's latest report,
  without its plans; the sync still returns them.
- The project summary (`longmemory://project/{project_id}/summary`) kept a
  task in `open_tasks` after `longmemory_update_task_state` marked it
  `completed`, `resolved` or `stale`, until the server restarted. A finished
  task now leaves `open_tasks` at once, as a restarted server reports it.
- Session turns no longer create false contradictions. Conflict reports are
  compact and paginated, and project memories and conflicts can be archived
  or dismissed through MCP and REST.
- Project context now bounds summary, constraint, architecture, failure, and
  next-step text before selecting other content, so those fixed fields cannot
  consume more than the requested token budget on their own.
- Notes with newline-separated preferences or facts now keep each claim in
  stored summaries without splitting wrapped lines into separate statements.
- The GitHub connector reported an exhausted quota (`x-ratelimit-remaining: 0`)
  and a fresh one (`x-ratelimit-used: 0`) as `null` in its `rate_limit`
  metadata, the same as a missing header. A header value of `0` is now kept.
- Embedded project-scoped writes. `longmemory_ingest` with a `project_id`,
  `longmemory_remember_decision` and connector imports go through
  `applyImportPlan`, which stored every node without a semantic vector, so
  those memories never received a vector score in recall (#216).
- The HTTP server never read `LONGMEMORY_TENANT_ID`/`LONGMEMORY_USER_ID`, so
  every restart silently re-scoped the engine (and the `/mcp` endpoint) to the
  `default` tenant and user, making memories saved under a configured scope
  unreachable after a restart (#215).
- MCP tool responses (`longmemory_ingest`, `longmemory_recall`, and others)
  embedded each node's full embedding vector, repeated across every place the
  node is nested in a response, inflating responses by thousands of tokens.
  Vectors are now stripped by default (`LONGMEMORY_MCP_INCLUDE_VECTORS=true`
  or a per-call `include_vectors: true` input restores them); ingest and
  recall responses also no longer repeat a node already returned in full
  elsewhere in the same response, and `structuredContent` — an unvalidated
  duplicate of `content[].text`, since no tool declares an `outputSchema` — is
  no longer emitted at all (#219).
- The GitHub connector's `path` filter now matches a directory and what is
  inside it, instead of every path that starts with the same characters, so
  `src` no longer lists `src-old/` or `srcmap.json`.

### Documentation

- Added a guide for connecting Grok's Bring Your Own MCP connector to
  LongMemory's Streamable HTTP MCP endpoint, covering tunneling for local
  testing, a TLS-terminated deployment for persistent use, and authentication
  (`integrations/grok-connectors.md`) (#176).

## [1.0.0] - 2026-08-31

LongMemory 1.0 is a ground-up architecture rewrite rather than an incremental
rename of the archived OpenMemory implementation. It consolidates the product
around one immutable TypeScript Hydrograph engine shared by every supported
surface.

### Product rename and release identity

- Renamed the product from OpenMemory to LongMemory.
- Renamed the npm package and executable to `longmemory`.
- Renamed public environment variables to the `LONGMEMORY_*` namespace.
- Renamed workspace state from `.openmemory/` to `.longmemory/`.
- Renamed dashboard routes, VS Code command IDs, MCP names, plugin IDs,
  integration folders, package metadata, assets, and documentation.
- Moved the canonical repository to
  `https://github.com/CaviraOSS/LongMemory`.
- Added an idempotent branding and file-header migration/checking tool.
- Added canonical CaviraOSS file headers to every comment-capable active file,
  with explicit exceptions for strict JSON, binary assets, generated metadata,
  license texts, and host-owned byte-exact files.
- Licensed the repository and primary packages under Apache License 2.0.
- Retained MIT only for the separately published n8n community package because
  n8n's strict validator requires it.

### Architecture: pre-phase HSG to immutable Hydrograph

#### Before the rewrite

The archived pre-phase implementation contained separate Python and JavaScript
SDKs, HSG memory sectors, direct framework adapters, multiple storage backends,
and a permissive five-tool MCP server. Important behavior was spread across
package-specific implementations and asynchronous wrappers.

Observed pre-phase limitations included:

- Separate Python and Node engine paths with behavior drift.
- Query-time cache and lifecycle mutation.
- Wall-clock-sensitive ranking and decay behavior.
- Unbatched or per-document embedding requests in several paths.
- Direct framework adapters with incomplete asynchronous lifecycle handling.
- Model-supplied user identifiers in MCP calls instead of server-bound identity.
- Destructive MCP operations without the current deny-by-default allowlist.
- Incomplete session isolation in conversational integrations.
- Retrieval that could return derived claims without the original source text.
- Dense additive graph scoring that diluted strong lexical, vector, or entity
  evidence when applied universally.

#### After the rewrite

- Replaced the HSG implementation with one immutable Hydrograph substrate.
- Made memory content, vectors, content hashes, provenance, valid-time history,
  and identity immutable after ingest.
- Separated mutable activation and lifecycle envelopes from source truth.
- Made library, CLI, HTTP, MCP, benchmark, dashboard, and editor surfaces call
  the same engine instead of maintaining parallel implementations.
- Standardized all durable storage around an in-memory store or SQLite.
- Separated recorded time from valid time throughout ingest, recall, history,
  supersession, and conflict handling.
- Added executable typed edges, world hierarchy, entities, grounding,
  contracts, conflict reporting, and explainable ingest/recall traces.
- Bound tenant, user, project, team, role, agent, task, and framework identity at
  trusted runtime boundaries rather than accepting model impersonation.
- Kept recall finite, read-only, permission-aware, and token bounded.

### Rewrite phase history

The new system was developed in explicit capability phases. Each phase extended
the same shared substrate instead of creating a new parallel engine.

#### Foundation and temporal substrate

- **Phase 1 - package foundation:** established the TypeScript package, public
  entry points, shared engine rule, CLI/server shells, and invariant documents.
- **Phase 2 - memory substrate:** added immutable nodes, content identity,
  facets, state envelopes, provenance, working memory, and core stores.
- **Phase 3 - temporal model:** added recorded time, observed time, valid-time
  intervals, point-in-time filtering, supersession, and timeline reconstruction.
- **Phase 4 - executable edges:** introduced typed edge handlers for support,
  contradiction, containment, derivation, grounding, equivalence, supersession,
  and semantic shift.
- **Phase 5 - entities:** added conservative entity resolution, aliases,
  candidate indexing, merge/create decisions, and temporal entity identity.
- **Phase 6 - worlds:** introduced endocortex/exocortex worlds, parent-child
  hierarchy, zones, containment, and scoped retrieval.
- **Phase 7 - grounding:** added source-backed facts, reliability, freshness,
  grounding thresholds, and world-grounded evidence gates.
- **Phase 8 - contracts:** added memory contracts, required/forbidden evidence,
  contradiction policy, confidence rules, and validation boundaries.
- **Phase 9 - mathematical primitives:** added activation, salience, decay,
  Hopfield/Oja-style updates, sketches, similarity, and scoring formulas.

#### Recall and memory evolution

- **Phase 10 - strict recall:** combined temporal validity, confidence,
  contracts, contradictions, grounding, entities, and bounded ranking.
- **Phase 11 - historical recall:** preserved superseded facts and enabled
  point-in-time reconstruction without mutating current truth.
- **Phase 12 - world-grounded recall:** required current external evidence for
  answers that depend on live world state.
- **Phase 13 - associative recall:** added BM25, semantic vectors, entities,
  activation, graph spread, session signals, diversity, and context assembly.
- **Phase 14 - reconsolidation:** added explicit, immutable memory revision and
  supersession rather than in-place content rewriting.
- **Phase 15 - consolidation:** added bounded combination of related memories,
  provenance preservation, and opt-in maintenance.
- **Phase 16 - compression:** added deterministic summaries and layered context
  compression while preserving lossless source text.
- **Phase 17 - ingest pipeline:** implemented the production staged ingest path,
  extraction, identity, graph updates, entities, temporal state, and traces.

#### Persistence and public surfaces

- **Phase 18 - SQLite:** added durable nodes, edges, worlds, entities, grounded
  facts, sketches, lifecycle state, migrations, integrity, and atomic updates.
- **Phase 19 - public API:** stabilized `createMemory`, ingest, recall, explain,
  world/entity access, timeline, stats, decay, reinforcement, and shutdown.
- **Phase 20 - HTTP server:** added dependency-light authenticated API routes,
  response envelopes, validation, rate limiting, concurrency limits, CORS,
  telemetry, health, and `Server-Timing`.
- **Phase 21 - CLI:** added stable JSON automation, interactive TUI behavior,
  project scoping, ingest/recall/maintenance commands, and server management.
- **Phase 22 - legacy migration:** added SQLite/JSON/JSONL import, duplicate and
  corruption handling, relation restoration, integrity checks, and reports.

#### Intelligence, projects, and interoperability

- **Phase 23 - connector intelligence:** added normalized source documents,
  permissions, provenance, cursors, rate limits, and import plans.
- **Phase 24 - connector catalog:** added GitHub, local files, Markdown, web,
  feeds, cloud documents, and extensible transport/mapper registries.
- **Phase 25 - project memory:** added tenant/organization/project worlds,
  architecture, decisions, tasks, conventions, failures, handoffs, and code
  impact tied to persisted source snapshots.
- **Phase 26 - multilingual memory:** added script/language detection,
  code-switch handling, multilingual tokenization, transliteration,
  cross-script aliases, and optional provenance-marked translation.
- **Phase 27 - MCP:** added stdio and authenticated Streamable HTTP transports,
  13 governed tools, readable resources, prompts, audit logging, read-only mode,
  and a deny-by-default tool allowlist.
- **Phase 28 - recovered features:** selectively restored useful archived
  behavior without restoring query-time mutation or duplicate engines.
- **Phase 29 - environment embeddings:** added OpenAI-compatible, Gemini, AWS
  Bedrock, Ollama, Siray, local HTTP, and deterministic fallback stacks with
  dimensions, tiers, retries, timeouts, and batched embedding support.
- **Phase 30 - performance hardening:** added bounded ingest/recall checks,
  cached immutable preparation, entity indexes, and large-world regression gates.
- **Phase 31 - retrieval quality:** added lossless evidence text, targeted
  matrix retrieval, calibrated feature fusion, aspect-aware evidence selection,
  polarity/exception coverage, and deterministic retrieval diagnostics.

### Retrieval redesign and measured outcomes

- Split speaker identity from ordinary body terms so common participant names no
  longer dominated BM25 ranking.
- Unified query and document token analysis to remove asymmetric stemming and
  tokenization behavior.
- Added lightweight stemming and lexical length calibration.
- Disabled RM3 expansion by default after controlled runs showed query drift and
  lower evidence quality when the initial top results were wrong.
- Added a bounded lexical coverage/phrase reranker for shortlist refinement.
- Replaced quadratic repeated MMR similarity scans with incremental cached
  maximum-similarity tracking.
- Added lossless evidence reconstruction so answers receive original source text
  alongside derived facets and claims.
- Added matrix-assisted retrieval for universal, contrast, and exception-style
  questions. Kept it targeted after global application reduced recall.
- Preserved the legacy linear calibrated signal blend after RRF experiments
  degraded Hit@K and MRR by discarding useful score magnitude.
- Reduced recall hot-path CPU by adding ASCII script fast paths, eliminating
  repeated script detection, hoisting tokenizer expressions, avoiding token
  object materialization, and caching node token counts.
- In measured LoCoMo profiling, recall compute at `k=20` fell from roughly
  147 ms to roughly 89 ms, and ingest CPU fell from 14-46 ms per node to about
  10 ms per node without changing retrieval outputs in the controlled check.
- The complete official comparison made LongMemory the only evaluated provider
  to complete all selected LongMemEval and LoCoMo cases in that run; competitor
  failures and incomplete denominators remained explicit rather than being
  rendered as zero scores.

### Deterministic memory lifecycle

- Replaced destructive/archive-style decay with deterministic envelope-only
  decay.
- Added hot, warm, and cold base rates adjusted by salience, confidence,
  grounding, retention, procedural/emotional value, contradiction, source
  support, and reinforcement.
- Made associative recall project decay without persisting it.
- Added explicit cursor-bounded `runDecay()` maintenance for persistence.
- Added monotonic, diminishing explicit reinforcement.
- Guaranteed that decay and reinforcement never rewrite content, summaries,
  vectors, provenance, IDs, hashes, or temporal truth.
- Added SQLite atomicity and audit records for persisted maintenance.

### Governed project and agent memory

- Added project world hierarchies and project-isolated connector sync, recall,
  timelines, decisions, tasks, failures, and context handoffs.
- Added immutable reusable Skills with versions, triggers, instructions,
  validation, resources, archives, and agent bindings.
- Added snapshot-derived CodeGraph symbol search, callers, callees, and reverse
  impact paths.
- Added provider-neutral past-agent session import with original role, order,
  timestamp, tool-call, provider, and source provenance.
- Added governed Chat Memory, Skill, LLM-Wiki, and CodeGraph assets.
- Added candidate/approved/deprecated/archived/failed lifecycle states.
- Added private/project/team/restricted/agent/task visibility and deny-first
  ACLs for user, team, role, agent, task, and framework identities.
- Added deterministic token-budgeted loadouts with direct, summary, tool, and
  reference injection modes.
- Added portable manifests with MCP discovery URIs and optional A2A-compatible
  Agent Card metadata without claiming a complete A2A task server.

### Session porter and AI Wiki

- Added read-only discovery and import adapters for Claude Code, Codex,
  OpenCode, Gemini CLI, VS Code Copilot Chat, Cline, and raw DeepSeek Harness
  records.
- Added portable session IR, preview, select, port, verify, and interactive TUI
  workflows.
- Made import idempotency depend on source harness plus native session ID and an
  immutable revision hash.
- Made changed sessions create new immutable revisions; unchanged sessions skip.
- Isolated per-session failures and included them in structured summaries.
- Added explicit `--jsonl` progress while preserving one-document JSON for
  ordinary automation.
- Added deterministic conversation-to-Markdown LLM-Wiki conversion with source
  provenance and optional agent binding.
- Explicitly rejected unsupported compressed DeepSeek records rather than
  silently parsing partial concatenated Zstandard frames.

### CLI and developer experience

- Added a native terminal application with Library, Review, and Transfer views.
- Added `init`, `status`, `memory list`, `ingest --stdin`, recall, explain,
  timeline, worlds, entities, migration, maintenance, project, Skill, asset,
  CodeGraph, agent, session, connector, and benchmark commands.
- Added stable non-interactive JSON and optional JSONL progress.
- Added workspace-aware `.longmemory/project.db` defaults and global overrides
  for database, project, user, and working directory.
- Canonicalized executable and module paths so linked npm shims work on Windows,
  macOS, and Linux.
- Kept prompting exclusive to explicitly interactive workflows.

### HTTP API and operational controls

- Added `/health`, `/v1/ingest`, `/v1/recall`, `/v1/explain/:id`,
  `/v1/worlds`, `/v1/worlds/:id`, `/v1/entities/:id`, `/v1/timeline`,
  `/v1/stats`, and `/v1/runtime`.
- Added consistent `{data, meta}` success envelopes and structured errors.
- Added optional bearer or `X-API-Key` authentication.
- Added maximum payload, active request, fixed-window rate limit, CORS, auth
  logging, runtime telemetry, and graceful close controls.
- Added platform-assigned `PORT` support while preserving local port `7331`.
- Added server-side-only dashboard credentials and removed client-bundled API
  secrets.

### MCP and integrations

- Added local stdio and authenticated Streamable HTTP MCP transports.
- Added 13 high-level tools for context, recall, ingest, decisions, tasks,
  explanation, conflicts, connectors, Skills, CodeGraph, and governed assets.
- Added project resources, prompts, tool filtering, read-only mode, and JSONL
  audit logs.
- Removed the experimental assimilation protocol and all duplicate integration
  engine wrappers.
- Added a strict n8n community node with Recall, Store, Explain, and Stats
  operations and `usableAsTool` support.
- Added an Agent Plugins 1.0 bundle for OpenClaw and compatible hosts.
- Added native Claude Code, Codex/ChatGPT desktop, and Gemini CLI packages.
- Added Cline, Continue, and LibreChat MCP configuration packs.
- Added runnable native-MCP examples for CrewAI, AutoGen, LangGraph/LangChain,
  OpenAI Agents SDK, and PydanticAI.
- Documented native MCP attachment for Dify, Flowise, and other compatible hosts.

### Dashboard and VS Code

- Added a production Next.js dashboard for health, memory browsing, ingest,
  project selection, activity, search, timelines, decay, settings, and chat.
- Added a same-origin server proxy so API credentials stay server-side.
- Removed dashboard controls that attempted to mutate immutable memory content.
- Added a native VS Code activity view, status indicators, quick note and
  selection ingest, recall, project context, explanation, reinforcement, decay,
  and session import.
- Added explicit AI-change sessions that capture bounded, redacted patches from
  editor buffers and direct workspace writes.
- Kept extension-detection heuristics opt-in, low confidence, review-only, and
  never automatically persisted.
- Added process tracking and Windows process-tree shutdown for CLI subprocesses.
- Packaged the extension as `longmemory-vscode` with its Apache license.

### Connectors and documents

- Added a unified connector contract with inspection, preview, dry-run,
  permissions, provenance, source versions, cursors, rate limits, updates, and
  deletions.
- Added repository and local filesystem intelligence, GitHub transport, Markdown,
  websites, feeds, cloud services, communication tools, project systems, and
  data connectors.
- Added extraction for PDF, DOCX, HTML, Markdown, plain text, source code, audio
  transcripts, and video-derived audio.
- Added atomic import plans instead of allowing connectors to write arbitrary
  memory chunks directly.

### Embedding providers

- Added OpenAI and OpenAI-compatible endpoints.
- Added Gemini Embedding 001 with required truncation renormalization.
- Added AWS Bedrock Titan, Ollama, Siray, local HTTP, OpenRouter-compatible, and
  DashScope-compatible configurations.
- Added environment-driven fast, smart, deep, and hybrid tiers.
- Added timeout, retry, dimension, model, batch size, and ordered fallback
  controls.
- Added batched Gemini embedding requests and provider-specific benchmark batch
  sizes.
- Made official semantic benchmark runs fail closed when a fallback provider was
  actually used.

### Benchmark and release engineering

- Replaced the archived benchmark scripts with a manifest-driven TypeScript
  runner and deterministic checkpoint/resume model.
- Added LongMemEval, LoCoMo, BEAM-1M, BEAM-10M, and deterministic smoke datasets.
- Added answer-at-every-cutoff evaluation with distinct answerer and judge roles.
- Added evidence Hit@K, recall, rank-weighted precision, MRR, nDCG, answer
  accuracy, temporal categories, abstention, stale-evidence, latency, context,
  and optional cost metrics.
- Added explicit incomplete-run accounting and `N/A` values instead of silently
  converting missing evidence or judgments to zero.
- Added comparative adapters for Mem0, Zep/Graphiti, Cognee, and Supermemory.
- Added a stable public K=5 scorecard and benchmark release gates.
- Added clean npm package builds that remove stale `dist` files before emission.
- Added package-content inspection to prevent test, legacy, or removed artifacts
  from reaching npm.
- Added Docker, Compose, Heroku, Railway, Render, DigitalOcean, and Vercel
  dashboard deployment files.
- Added npm, n8n, VS Code, container, and trusted-publisher workflow definitions.
- Added dependency auditing and a zero-vulnerability dashboard release lockfile.
- Added release validation without shipping active test suites or Vitest.

### Breaking changes from pre-phase OpenMemory

- The product and repository are now LongMemory.
- The primary JavaScript package changed from `openmemory-js` to `longmemory`.
- The primary CLI changed from `opm`/`openmemory-js` to `longmemory`.
- Environment variables changed from `OM_*`/`OPENMEMORY_*` to
  `LONGMEMORY_*`, with only selected internal configuration aliases retained.
- The default network port changed from `8080` to `7331`.
- The default workspace database moved to `.longmemory/project.db`.
- The former embedded Python engine was removed. Python now accesses the single
  TypeScript engine through the self-hosted HTTP API.
- Postgres, Valkey, Qdrant, and separate Python-engine storage claims from the
  archived line are not part of the LongMemory 1.0 public contract.
- Direct LangChain/CrewAI/AutoGen memory wrappers were replaced by official MCP
  client surfaces and thin examples.
- The former permissive MCP query/store/get/delete/list interface was replaced
  by governed high-level tools with server-bound identity and audit policy.
- Destructive delete and model-selected identity are not exposed through the new
  MCP surface.
- Query-time mutation, implicit wall-clock decay, and hidden maintenance timers
  were removed.
- Compatibility is delivered through temporary registry bridge packages, not by
  preserving old runtime namespaces throughout the engine.

### Migration guidance

JavaScript:

```bash
npm uninstall openmemory-js
npm install longmemory
```

Python:

```bash
pip uninstall openmemory-py
pip install longmemory-sdk
```

Data:

```bash
longmemory migrate \
  --from ./legacy.db \
  --to ./longmemory.db \
  --report ./migration-report.json
```

See [`MIGRATION.md`](MIGRATION.md) and [`docs/migration.md`](docs/migration.md)
for package, database, and session migration details.

## Archived pre-phase lineage

The following entries describe the archived OpenMemory implementation and are
not statements about the LongMemory 1.0 public contract.

## [OpenMemory 1.3.0] - 2025-12-20

### Added

- Simplified the archived Python SDK to a zero-configuration `Memory()` API.
- Reworked the archived benchmark suite in TypeScript with LongMemEval and
  multi-backend comparison.
- Added `Memory.wipe()` and database reset support for benchmark isolation.
- Added embedding model, vector dimension, database path, and provider
  environment overrides.
- Added additional Postgres vector-store operation logging.

### Fixed

- Corrected Ollama model override and embedding dimension handling.
- Corrected deep-tier semantic embedding configuration.
- Reduced benchmark cross-user contamination through reset handling.
- Corrected benchmark environment loading and dataset path resolution.

### Changed

- Replaced the former `OpenMemory` Python class entry point with `Memory`.
- Moved the benchmark implementation from Python to TypeScript.
- Expanded archived Python and JavaScript SDK documentation.

## [OpenMemory 1.2.2] - 2024-11

- Fixed consolidation edge cases.
- Improved multi-user query isolation.
- Corrected vector dimension handling.

## [OpenMemory 1.2.1] - 2024-11

- Improved large-dataset performance.
- Improved archived sector classification behavior.

## [OpenMemory 1.2.0] - 2024-10

- Added the original multi-sector memory architecture.
- Added the original cognitive decay system.
- Added reflection and consolidation.

## [OpenMemory 1.1.0] - 2024-09

- Added the initial TypeScript SDK.
- Added SQLite vector storage.
- Added basic query and add operations.

## [OpenMemory 1.0.0] - 2024-08

- Published the original Python SDK.
- Established the initial local-first architecture.
- Added basic memory operations.

[Unreleased]: https://github.com/CaviraOSS/LongMemory/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/CaviraOSS/LongMemory/releases/tag/v1.0.0
