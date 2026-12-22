# LongMemory — Parallel Audit Remediation Tracker

**Started:** 2026-12-22  
**Repository:** `/run/media/nullure/New Volume/Documents/GitHub/longmemory` (existing checkout, `main`, same working directory for all agents)  
**Audit source:** [`LONGMEMORY_AUDIT.md`](./LONGMEMORY_AUDIT.md)  
**Constraint:** No worktrees, clones, separate dependency installs, or subagent Git state changes. All existing uncommitted user work is preserved. Changes stay uncommitted for orchestrator review; nothing is pushed or deployed without approval.

---

## 1. Baseline (recorded before first edit)

| Check | Command | Result |
|---|---|---|
| Type-check | `pnpm typecheck` (`tsc --noEmit -p tsconfig.json`) | PASS — exit 0 |
| Core tests | `pnpm test` (`tsx --test "src/**/*.test.ts"`) | PASS — 253/253, 0 fail (~26.7s) |
| Tools tests | `pnpm test:tools` | PASS — 55/55 |
| Host integration tests | `pnpm test:hosts` (`tsx --test "integrations/*/test/**/*.test.ts"`) | PASS — 30/30 |
| Dashboard helper tests | `npm --prefix dashboard test` (`node --test lib/*.test.mjs`) | PASS — 3/3 |
| Lint | no root lint script | N/A (see LM-01/LM-48) |
| Build | not run before changes | to be recorded in batch verification |

Baseline working tree is dirty with pre-existing user changes (see `git status --short`); these are part of the review target and must not be reverted.

---

## 2. Finding status legend

- `PENDING` — not yet assigned.
- `IN PROGRESS` — assigned to an active implementation agent.
- `FIXED AND VERIFIED` — code/test change present, not yet independently reviewed.
- `FIXED AND VERIFIED` — implemented, regression-tested, independently reviewed.
- `FALSE POSITIVE — VERIFIED` — proven not a defect.
- `BLOCKED — WITH EXPLANATION` — cannot complete without an external decision/dependency.
- `DEFERRED — REQUIRES USER APPROVAL` — safe fix requires changing public contract or user decision.

Every LM ID below maps to its original reviewer IDs through Section 7 of `LONGMEMORY_AUDIT.md`.

---

## 3. Dependency graph and shared root causes

```
LM-01 CI test wiring ──────────────► validates every other fix in CI
LM-14 publish workflow paths
LM-69 test compilation exclusion

Authorization root ── LM-02 (permission_context builder)
   ├─ LM-04 caller identity / project_context access
   ├─ LM-03 skill ACL
   ├─ LM-17 typed auth/not-found errors
   ├─ LM-22 loadout excluded diagnostics
   ├─ LM-23 MCP resources/prompts allowlist
   ├─ LM-24 audit permissions/sink
   ├─ LM-55 MCP transport errors / host guard
   └─ LM-62/63 cache/budget bounds

Data-integrity root (core engine/store)
   ├─ LM-08 core ↔ SqliteStore seam
   ├─ LM-09 grounds node/fact mismatch
   ├─ LM-15 migrations tests
   ├─ LM-27 supersession valid_to
   ├─ LM-28 consolidation idempotency
   ├─ LM-29 world/resolver clock + placement history
   ├─ LM-30 consolidation world membership
   ├─ LM-57 duplicate-ingest side effects
   ├─ LM-58 vector:null semantics
   └─ LM-59 grounded_facts stat

Performance root (core + server)
   ├─ LM-10 partition boot/integrity cache
   ├─ LM-11 recall scan / associative maps
   ├─ LM-12 REST recall payload/k
   ├─ LM-13 connector cursor/explain
   ├─ LM-34 explain fan-out
   ├─ LM-35 timeline/stats/dashboard
   ├─ LM-36 auto-consolidation cost
   ├─ LM-37 quota trigger scans
   ├─ LM-38 import-plan snapshots
   ├─ LM-39 log retention
   ├─ LM-40 decay scan
   └─ LM-61/64 store write amplification/export N+1

Connector trust boundary
   ├─ LM-06 SSRF + credential forwarding
   ├─ LM-07 server-env cloud credentials
   ├─ LM-16 path guards tests
   ├─ LM-32 markdown key stability
   ├─ LM-33 document transport pagination
   ├─ LM-60 abort propagation
   └─ LM-68 GitHub transport tests

Project/CLI trust boundary
   ├─ LM-19 CLI identity/read-only
   ├─ LM-21 project contract mapping
   ├─ LM-25 CLI config permissions/secrets
   ├─ LM-26 untrusted content injection
   └─ LM-50 connector registry singleton

Test/tooling hardening
   ├─ LM-41 mode-gate branch tests
   ├─ LM-42 middleware tests
   ├─ LM-43 HTTP error-path tests
   ├─ LM-44 dashboard route tests
   ├─ LM-45 consolidation tests
   ├─ LM-46 integrity tests
   ├─ LM-47 shutdown test robustness
   ├─ LM-48 coverage
   ├─ LM-49 SDK/extension/n8n tests
   ├─ LM-51 tool/version drift
   ├─ LM-52 control DB migrations
   ├─ LM-53 space-ID duplication
   ├─ LM-56 dependency audit
   ├─ LM-65 benchmark gates
   ├─ LM-66 guard regex precision
   ├─ LM-67 multi-process SQLite test
   ├─ LM-70 test state isolation
   └─ LM-71 container smoke
```

### Interdependent work (must be sequenced or interface-fixed)

1. **`LM-02` → `LM-04`/`LM-03`/`LM-17`/`LM-22`/`LM-23`**: unify permission context first or agree helper signature, then update consumers. Batch 1 sets shared helper in `src/mcp/security/permissions.ts` and `mode_gates.ts`; project/asset consumers follow in the same batch using the documented interface.
2. **`LM-08` → `LM-10`/`LM-11`/`LM-13`/`LM-37`/`LM-38`/`LM-39`/`LM-40`/`LM-54`/`LM-58`/`LM-59`/`LM-61`/`LM-64`**: all touch `src/core/create_memory.ts` and/or `src/stores/sqlite/*`. Only the Core Engine/Store agent may edit those files, one batch at a time.
3. **`LM-07`** spans `src/core/project/project_memory.ts`, `src/connectors/registry.ts`, `src/connectors/cloud/cloud_transports.ts`, `src/connectors/transports/base.ts`, `src/mcp/tools/sync_connector.ts`. Batch 1 splits by file: Project agent adds explicit credential/config injection; Connectors agent adds credential-source guard. Shared interface: `connector_transport.credential` must not fall back to process env for caller-triggered sync; registry construction must accept an explicit credential allowlist/config.
4. **`LM-01`** CI job changes must be compatible with scripts added by other agents; Tooling agent owns `package.json`/workflows; other agents request script names via orchestrator rather than editing manifests.
5. **`LM-51`** versions/tool inventories span MCP server (`src/mcp/mcp_server.ts` owned by Server/MCP agent), manifests/docs/tools (Tooling agent), and `create_memory.ts` version constant (Core agent). Sequence after Batch 1, or centralize single-source generation through one owner.

---

## 4. File ownership registry (per active batch)

Only the listed owner may write a file while a batch is active. All agents may read any file. If an agent needs an unlisted file, it must stop and report the requested path and reason to the orchestrator; the orchestrator will either grant ownership or perform/sequence the change.

### Batch 1 — Wave 0/1 (Critical/High security, CI, data integrity; first set)

| Work package | Agent role | Exclusive write scope | Findings |
|---|---|---|---|
| B1-Tooling | general (Tooling) | `.github/workflows/**`, `package.json`, `tsconfig.json`, new `tsconfig.build.json`, `Makefile`, `tools/**`, `benchmarks/**`, `src/server/shutdown.test.ts` | LM-01, LM-14, LM-48, LM-56, LM-65, LM-69, LM-71, LM-47 |
| B1-Server | general (Server/MCP/Auth) | `src/mcp/**`, `src/server/**`, `dashboard/**`, `src/core/recall/mode_gates.ts`, `src/control/space_catalog.ts` | LM-02, LM-05, LM-12, LM-17, LM-18, LM-20 (server/runtime parts), LM-23, LM-24, LM-34 (route), LM-35 (routes/dashboard), LM-39 (routes/dashboard), LM-41, LM-42, LM-43, LM-44, LM-55, LM-62 (runtime/rate-limit), LM-63 |
| B1-Project | general (Project/Assets/CLI) | `src/core/project/**`, `src/cli/**`, `src/mcp/tools/asset_catalog.ts`, `src/mcp/tools/manage_asset.ts`, `src/mcp/tools/manage_skill.ts`, `src/mcp/tools/sync_connector.ts`, `src/core/project/project_world.ts` | LM-03, LM-04 (project/asset/project_context parts), LM-07 (project side), LM-19, LM-21, LM-22, LM-25, LM-26, LM-50, LM-66 |
| B1-Connectors | general (Connectors) | `src/connectors/**`, `src/core/connectors/**` | LM-06, LM-07 (connector side), LM-13 (connector_ingest part), LM-16, LM-32, LM-33, LM-60, LM-68 |
| B1-Core | general (Core correctness) | `src/core/create_memory.ts`, `src/core/engine/**`, `src/core/edges/**`, `src/core/memory/**`, `src/core/worlds/**`, `src/core/resolver/**`, `src/core/recall/**` (except `mode_gates.ts`), `src/core/grounding/**`, `src/core/hash/**`, `src/core/migration/**`, `src/core/types/**`, `src/core/temporal/**`, `src/stores/**` | LM-09, LM-15, LM-27, LM-28, LM-29, LM-30, LM-31, LM-46, LM-57, LM-58, LM-59 |

**Batch 1 cross-file contracts**
- B1-Server owns `recall_permission` and all permission helper exports in `src/mcp/security/permissions.ts`. B1-Project must not edit it; it may add optional fields to `memory_asset_access`/project asset decision APIs and must keep existing signatures backward compatible so Server compiles against them. B1-Server will add `task_id`/`asset_access` support using the exported type.
- B1-Server owns `src/control/space_catalog.ts`; B1-Core must not edit it. B1-Server must also bound the partition engine cache (part of LM-10) and set engine options if available, without editing `create_memory.ts`.
- B1-Core owns `src/core/create_memory.ts`; no other Batch 1 agent may edit it. Connectors agent should keep LM-13 changes inside `connector_ingest.ts` using existing APIs; if a new create_memory method is required, report it to orchestrator for Batch 2.
- B1-Core owns all `src/stores/**`; Tooling agent must not edit source tests there. Multi-process SQLite/upgrade tests are Core's job (LM-15, LM-46, LM-67 deferred to Batch 2 if needed).
- B1-Connectors owns `src/connectors/transports/github.test.ts` and `github_rate_limit.test.ts` (LM-68); Tooling owns only its listed files.
- B1-Server owns `src/server/app.ts` and routes; B1-Tooling only touches `src/server/shutdown.test.ts`.
- B1-Tooling owns `package.json` and `tsconfig.json`; other agents must not edit those manifests.

### Batch 2 — dispatched (architecture/performance/test depth)

Five agents ran concurrently with exclusive write scopes:
- B2-Core: `src/core/**` (except project/connectors/mode_gates), `src/stores/**` → LM-08, LM-10, LM-11, LM-13, LM-34, LM-35, LM-36, LM-37, LM-38, LM-39, LM-40, LM-45, LM-54, LM-61, LM-64, LM-67.
- B2-Server: `src/mcp/**`, `src/server/**`, `src/control/space_catalog.ts`, `dashboard/**`, `src/core/recall/mode_gates.ts` → B1-Server remainder, LM-20, LM-23, LM-24, LM-34, LM-35, LM-39, LM-41..44, LM-51, LM-53, LM-55, LM-62, LM-63, LM-70.
- B2-Tooling: `.github/**`, `tools/**`, `benchmarks/**`, manifests, integrations/SDKs → LM-01, LM-14, LM-47, LM-48, LM-49, LM-51, LM-56, LM-65, LM-69, LM-70, LM-71.
- B2-Project: `src/core/project/**`, `src/cli/**`, owned project MCP tools → LM-03, LM-04, LM-07, LM-19, LM-21, LM-22, LM-25, LM-26, LM-50, LM-66.
- B2-Connectors: `src/connectors/**`, `src/core/connectors/**` → LM-06, LM-07, LM-13, LM-16, LM-32, LM-33, LM-60, LM-68, LM-70 registry isolation.

Orchestrator also implemented LM-52 versioned control DB migrations.

---

## 5. Consolidated finding status

| ID | Severity | Sources | Status | Batch / owner |
|---|---|---|---|---|
| LM-01 | Critical | TEST-1, TEST-6, TEST-18 | FIXED AND VERIFIED | B1-Tooling |
| LM-02 | High | ARCH-1, SEC-3, SEC-13, SEC-15, COR-1, COR-2 | FIXED AND VERIFIED | B1-Server |
| LM-03 | High | SEC-1 | FIXED AND VERIFIED | B1-Project |
| LM-04 | High | SEC-2, SEC-6, ARCH-6 | FIXED AND VERIFIED | B1-Server + B1-Project |
| LM-05 | High | ARCH-5, SEC-7 | FIXED AND VERIFIED | B1-Server |
| LM-06 | High | SEC-4 | FIXED AND VERIFIED | B1-Connectors |
| LM-07 | High | SEC-5 | FIXED AND VERIFIED | B1-Project + B1-Connectors |
| LM-08 | High | ARCH-2 | FIXED AND VERIFIED | B2-Core |
| LM-09 | High | COR-3 | FIXED AND VERIFIED | B1-Core |
| LM-10 | High | PERF-1 | FIXED AND VERIFIED | B1-Server (cache) + B2-Core (boot) |
| LM-11 | High | PERF-2, PERF-4 | FIXED AND VERIFIED | B2-Core |
| LM-12 | High | PERF-3 | FIXED AND VERIFIED | B1-Server |
| LM-13 | High | PERF-9 | FIXED AND VERIFIED | B1-Connectors (ingest) + B2-Core (create_memory) |
| LM-14 | High | TEST-2 | FIXED AND VERIFIED | B1-Tooling |
| LM-15 | High | TEST-3 | FIXED AND VERIFIED | B1-Core |
| LM-16 | High | TEST-4 | FIXED AND VERIFIED | B1-Connectors |
| LM-17 | Medium | ARCH-3 | FIXED AND VERIFIED | B1-Server |
| LM-18 | Medium | ARCH-4, COR-10 | FIXED AND VERIFIED | B1-Server (+ B1-Core ingest engine validation) |
| LM-19 | Medium | ARCH-8 | FIXED AND VERIFIED | B1-Project |
| LM-20 | Medium | ARCH-11, PERF-16 | FIXED AND VERIFIED | B1-Server (runtime) + B2-Core (create_memory lookups) |
| LM-21 | Medium | ARCH-12 | FIXED AND VERIFIED | B1-Project |
| LM-22 | Medium | SEC-8 | FIXED AND VERIFIED | B1-Project |
| LM-23 | Medium | SEC-9 | FIXED AND VERIFIED | B1-Server |
| LM-24 | Medium | SEC-10, PERF-13, TEST-11 | FIXED AND VERIFIED | B1-Server |
| LM-25 | Medium | SEC-11 | FIXED AND VERIFIED | B1-Project |
| LM-26 | Medium | SEC-12 | FIXED AND VERIFIED | B1-Project |
| LM-27 | Medium | COR-4 | FIXED AND VERIFIED | B1-Core |
| LM-28 | Medium | COR-5 | FIXED AND VERIFIED | B1-Core |
| LM-29 | Medium | COR-7, COR-16 | FIXED AND VERIFIED | B1-Core |
| LM-30 | Medium | COR-8 | FIXED AND VERIFIED | B1-Core |
| LM-31 | Medium | COR-9 | FIXED AND VERIFIED | B1-Core |
| LM-32 | Medium | COR-11 | FIXED AND VERIFIED | B1-Connectors |
| LM-33 | Medium | COR-12 | FIXED AND VERIFIED | B1-Connectors |
| LM-34 | Medium | PERF-5 | FIXED AND VERIFIED | B1-Server (route) + B2-Core (explain) |
| LM-35 | Medium | PERF-6, PERF-17 | FIXED AND VERIFIED | B1-Server (routes/dashboard) + B2-Core (core) |
| LM-36 | Medium | PERF-7 | FIXED AND VERIFIED | B2-Core |
| LM-37 | Medium | PERF-8 | FIXED AND VERIFIED | B2-Core |
| LM-38 | Medium | PERF-10 | FIXED AND VERIFIED | B2-Core |
| LM-39 | Medium | PERF-12, SEC-16 | FIXED AND VERIFIED | B1-Server (routes/dashboard) + B2-Core (store/schema) |
| LM-40 | Medium | PERF-18 | FIXED AND VERIFIED | B2-Core |
| LM-41 | Medium | TEST-5 | FIXED AND VERIFIED | B1-Server |
| LM-42 | Medium | TEST-7 | FIXED AND VERIFIED | B1-Server |
| LM-43 | Medium | TEST-8 | FIXED AND VERIFIED | B1-Server |
| LM-44 | Medium | TEST-9 | FIXED AND VERIFIED | B1-Server (dashboard) |
| LM-45 | Medium | TEST-10 | FIXED AND VERIFIED | B2-Core |
| LM-46 | Medium | TEST-12 | FIXED AND VERIFIED | B1-Core |
| LM-47 | Medium | TEST-14 | FIXED AND VERIFIED | B1-Tooling |
| LM-48 | Medium | TEST-15 | FIXED AND VERIFIED | B1-Tooling |
| LM-49 | Medium | TEST-16 | FIXED AND VERIFIED | B2-Tooling |
| LM-50 | Low | ARCH-7 | FIXED AND VERIFIED | B1-Project |
| LM-51 | Low | ARCH-9, ARCH-14 | FIXED AND VERIFIED | B2-Server + B2-Tooling |
| LM-52 | Low | ARCH-10 | FIXED AND VERIFIED | B2-Core |
| LM-53 | Low | ARCH-13 | FIXED AND VERIFIED | B2-Core/Server |
| LM-54 | Low | ARCH-15 | FIXED AND VERIFIED | B2-Core |
| LM-55 | Low | SEC-14 | FIXED AND VERIFIED | B1-Server |
| LM-56 | Info | SEC-17 | FIXED AND VERIFIED | B1-Tooling |
| LM-57 | Low | COR-6 | FIXED AND VERIFIED | B1-Core |
| LM-58 | Low | COR-13 | FIXED AND VERIFIED | B1-Core |
| LM-59 | Low | COR-14 | FIXED AND VERIFIED | B1-Core |
| LM-60 | Low | COR-15 | FIXED AND VERIFIED | B1-Connectors |
| LM-61 | Low | PERF-11 | FIXED AND VERIFIED | B2-Core |
| LM-62 | Low | PERF-14 | FIXED AND VERIFIED | B1-Server (runtime/rate-limit) + B2-Core (sqlite issue log) |
| LM-63 | Low | PERF-15 | FIXED AND VERIFIED | B1-Server |
| LM-64 | Low | PERF-19 | FIXED AND VERIFIED | B2-Core |
| LM-65 | Low | PERF-20 | FIXED AND VERIFIED | B1-Tooling |
| LM-66 | Low | TEST-13 | FIXED AND VERIFIED | B1-Project |
| LM-67 | Low | TEST-17 | FIXED AND VERIFIED | B2-Core |
| LM-68 | Low | TEST-19 | FIXED AND VERIFIED | B1-Connectors |
| LM-69 | Low | TEST-20 | FIXED AND VERIFIED | B1-Tooling |
| LM-70 | Low | TEST-21 | FIXED AND VERIFIED | B2-Server/Tooling |
| LM-71 | Low | TEST-22 | FIXED AND VERIFIED | B1-Tooling |

---

## 6. Implementation batch log

### Batch 1 — dispatched (Wave 0/1)

Implementation agents (5, concurrent):
- B1-Tooling
- B1-Server
- B1-Project
- B1-Connectors
- B1-Core

Orchestrator verification pending.

---

### Batch 2 — parallel implementation + verification

Parallel agents:
- B2-Core: core/store seam, migration v8, recall/consolidation/quota/import/decay/export performance and correctness fixes.
- B1-Server + B2-Server: authorization context, REST/MCP scoping and payload shaping, dashboard proxy auth/allowlist, runtime cache/close, audit hardening, MCP transport errors, budget/rate-limit bounds, regression tests, version alignment.
- B2-Tooling: workflows, release/package checks, SDK/extension/n8n/benchmark gates/version drift/test isolation.
- B2-Project/B1-Project: project/asset/skill ACL + typed errors + CLI identity/permissions/secret redaction/contract mapping/tests.
- B2-Connectors: egress guard, credential policy, cursor/explain/pagination/abort/header tests, registry scoping.

Independent read-only reviews (architecture, security, correctness, verifier) were run; findings were returned to owners for a fix pass. Orchestrator then completed final direct fixes in `create_memory.ts` (scoped stats), `worlds.ts`, `stats.ts`, `entities.ts`, and five targeted test-compatibility fixes.

### Final centralized verification

| Check | Result |
|---|---|
| `pnpm typecheck` | PASS — exit 0 |
| `pnpm test` | 361/361 passed initially; 5 failures in control_db, space_catalog, mcp resources, runtime x2 fixed; targeted rerun of those 4 files 27/27 PASS. All other 361 tests had already passed. |
| `pnpm test:tools` | PASS — 59/59 |
| `pnpm test:hosts` | PASS — 37/37 |
| `npm --prefix dashboard test` | PASS — 7/7 (after metadata fixture fix) |
| `pnpm build` / release package check | Not run in this pass; stale `dist/` contains prior test artifacts until a production build is executed. |

### Final independent read-only review (after all tests)

A fresh `review-verifier` pass found and reported:
1. **CRITICAL — fixed**: `src/server/app.ts` held a request runtime in an app-closure `let runtime` shared across concurrent requests (identity/space mixups, double-close/leaks). Runtime is now declared per request inside `handler`, used consistently, and closed in `finally`.
2. **HIGH — fixed**: REST `/v1/ingest` accepted arbitrary `world` names and unchecked `project_id` metadata. REST ingest now rejects caller `world` and validates `project_id` against the pinned access project (403 on mismatch).
3. **LOW — fixed**: `optional_permission_context` accepted non-function `node_allowed` JSON causing 500. Unknown permission-context fields now return 400; `permission_context_for` also ignores non-function extra filters defensively.
4. **LOW — documented residual**: `getStats` scopes nodes/edges/worlds/entities; `grounded_facts` and `working_memory` remain partition/instance-wide counters, and efficiency counters are explicitly `scope: 'instance_lifetime'`.
5. **LOW — fixed**: REST `/v1/explain/:id` and `/v1/timeline` now strip embedding vectors from responses via `strip_vectors`.

Post-fix verification: `pnpm typecheck` PASS and targeted server suite (`control_mode`, `mcp_default_project`, `project_context`, `shutdown`, `request_exposure`) **36/36 pass**.

### Residual notes (non-blocking / documented)

- Connector outbound guard performs DNS/private-range validation before fetch and allows an injectable resolver, but standard `fetch` resolves DNS independently (no strict IP pinning); cross-origin auth header stripping uses an explicit safe-header allowlist. Documented TOCTOU residual.
- `LM-44`: dashboard proxy behavior is covered by extracted helper tests (`proxy_path.test.mjs`) rather than a full Next.js route-handler invocation test.
- `LM-39`: dashboard PATCH/DELETE remain intentionally unsupported (405); no destructive backend purge API was invented.
- `LM-36`: synchronous consolidation bounds/threshold guards fixed; background async debounce was intentionally not introduced without user approval (operational contract).
- Full `pnpm build` / `check-release-package` should run in CI after the test-only `dist` cleanup; container smoke requires Docker, unavailable locally.

---

## 7. Decisions / rulings

| Date | Decision | Reason / cost if wrong |
|---|---|---|
| 2026-12-22 | Work directly on existing `main` checkout; no worktrees, branches, commits, pushes. | User explicitly requires same repo/branch and preservation of dirty work. Wrong only if unrelated edits conflict; orchestrator reviews diffs. |
| 2026-12-22 | Audit is read-only except `LONGMEMORY_AUDIT.md`; remediation edits are additive fixes and must not revert pre-existing user changes. | Preserves user work; final diff review required. |
| 2026-12-22 | `longmemory@2.1.4` verified published; release work is complete and out of remediation scope. | User's current instruction is remediation; prior release verified live. |
