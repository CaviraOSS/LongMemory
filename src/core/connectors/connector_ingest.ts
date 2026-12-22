/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                      /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/core/connectors/connector_ingest.ts
 *  usage : implements the LongMemory connector ingest component
 */


import type { long_memory } from '../create_memory.js';
import type { HydroNode } from '../types/hydro_node.js';
import type { Connector } from './connector.js';
import { public_permission, type connector_permission } from './permission.js';
import { empty_cursor, type SyncCursor } from './sync_cursor.js';
import type { ConnectorSyncItem, HydrographImportPlan } from './source_event.js';

type node_lookup = (id: string) => Promise<HydroNode | null> | HydroNode | null;

export type connector_sync_memory = Pick<long_memory, 'applyImportPlan'> & Partial<Pick<long_memory, 'explain' | 'getConnectorCursor' | 'setConnectorCursor'>> & {
    /**
     * Cheap point lookup without explain's full edge scan. Core's long_memory does not expose it yet;
     * when present sync prefers it over explain, otherwise it falls back to explain.
     */
    loadNode?: node_lookup;
    getNode?: node_lookup;
};

export type connector_sync_options = {
    mode?: 'full' | 'incremental';
    dry_run?: boolean;
    retry_failed?: number;
    default_permission?: connector_permission;
    signal?: AbortSignal;
    now?: () => number;
    cursor_key?: string;
    /** Persist the staged sync cursor every N committed items and at completion. */
    cursor_flush_interval?: number;
    /** Keep at most N plans on the returned report; larger syncs report plans_omitted. */
    max_report_plans?: number;
    /** @internal Shared owner when memory is wrapped to observe an import. */
    sync_owner?: object;
    transform_plan?: (plan: HydrographImportPlan, item: ConnectorSyncItem, context: { signal?: AbortSignal }) => HydrographImportPlan | Promise<HydrographImportPlan>;
};

export type connector_sync_report = {
    connector_id: string;
    mode: 'full' | 'incremental';
    dry_run: boolean;
    discovered: number;
    created: number;
    updated: number;
    deleted: number;
    unchanged: number;
    permission_changed: number;
    moved: number;
    renamed: number;
    applied_plans: number;
    node_ids: string[];
    edge_ids: string[];
    world_ids: string[];
    plans: HydrographImportPlan[];
    plans_omitted: number;
    failures: Array<{ item_id: string; attempts: number; message: string }>;
    cursor: SyncCursor;
    started_at: number;
    completed_at: number;
};

const pending_syncs = new WeakMap<object, Map<string, Promise<void>>>();
const transient_error_codes = new Set([
    'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);

// Cursor persistence is an operational write. Its failure is retried like a transient item error,
// but wrapped so a plain store error still qualifies for the retry policy below.
class retryable_sync_error extends Error {
    constructor(readonly original: unknown) {
        super(original instanceof Error ? original.message : String(original));
        this.name = 'retryable_sync_error';
    }
}

const is_abort_error = (error: unknown, signal?: AbortSignal): boolean =>
    signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');

const is_transient_error = (error: unknown): boolean => {
    if (error instanceof retryable_sync_error) return true;
    if (!error || typeof error !== 'object') return false;
    const record = error as { retryable?: unknown; status?: unknown; code?: unknown; name?: unknown; cause?: { code?: unknown } };
    if (record.retryable === true) return true;
    if (typeof record.status === 'number' && (record.status === 408 || record.status === 429 || record.status >= 500)) return true;
    const code = typeof record.code === 'string' ? record.code : typeof record.cause?.code === 'string' ? record.cause.code : null;
    if (code && transient_error_codes.has(code)) return true;
    return error instanceof Error && (record.name === 'TimeoutError');
};

const has_node_lookup = (memory: connector_sync_memory): boolean => Boolean(memory.loadNode || memory.getNode || memory.explain);

const load_node = async (memory: connector_sync_memory, id: string): Promise<HydroNode | null> => {
    if (memory.loadNode) return await memory.loadNode(id) ?? null;
    if (memory.getNode) return await memory.getNode(id) ?? null;
    if (memory.explain) return (await memory.explain(id)).node;
    return null;
};

// Syncs of one source in the same memory instance must see each other's cursor updates.
export async function sync_connector(connector: Connector, memory: connector_sync_memory, options: connector_sync_options = {}): Promise<connector_sync_report> {
    const owner = options.sync_owner ?? memory;
    const key = options.cursor_key ?? connector.cursor_key ?? connector.id;
    let pending = pending_syncs.get(owner);
    if (!pending) { pending = new Map(); pending_syncs.set(owner, pending); }
    const previous = pending.get(key) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => done);
    pending.set(key, tail);
    try {
        options.signal?.throwIfAborted();
        await previous;
        options.signal?.throwIfAborted();
        return await run_sync(connector, memory, options);
    } finally {
        release();
        void tail.then(() => { if (pending.get(key) === tail) pending.delete(key); });
    }
}

async function run_sync(connector: Connector, memory: connector_sync_memory, options: connector_sync_options): Promise<connector_sync_report> {
    const now = options.now ?? Date.now;
    const started_at = now();
    const mode = options.mode ?? 'incremental';
    const cursor_key = options.cursor_key ?? connector.cursor_key ?? connector.id;
    const cursor = mode === 'full' ? empty_cursor(connector.id, started_at) :
        (memory.getConnectorCursor ? await memory.getConnectorCursor(cursor_key) : await connector.getCursor()) ?? empty_cursor(connector.id, started_at);
    options.signal?.throwIfAborted();
    // Stage cursor changes in memory and persist them in batches. Mutating this single staged copy
    // avoids cloning and rewriting the whole cursor for every item.
    const staged: SyncCursor = { ...cursor, items: { ...cursor.items }, metadata: { ...cursor.metadata } };
    const report: connector_sync_report = {
        connector_id: connector.id, mode, dry_run: options.dry_run ?? false, discovered: 0,
        created: 0, updated: 0, deleted: 0, unchanged: 0, permission_changed: 0, moved: 0, renamed: 0,
        applied_plans: 0, node_ids: [], edge_ids: [], world_ids: [], plans: [], plans_omitted: 0, failures: [], cursor: staged,
        started_at, completed_at: started_at,
    };
    const retries = Math.max(0, options.retry_failed ?? 2);
    const flush_interval = Math.max(1, Math.floor(options.cursor_flush_interval ?? 50));
    const max_report_plans = Math.max(0, Math.floor(options.max_report_plans ?? 100));
    let dirty_count = 0;
    const dirty_item_ids = new Set<string>();

    const flush_cursor = async (): Promise<void> => {
        if (dirty_count === 0) return;
        const snapshot = structuredClone(staged);
        try {
            await memory.setConnectorCursor?.(cursor_key, snapshot);
            await connector.setCursor(snapshot);
        } catch (error) {
            if (error instanceof Error && error.name === 'AbortError') throw error;
            throw new retryable_sync_error(error);
        }
        dirty_count = 0;
        dirty_item_ids.clear();
    };

    try {
        for await (const item of connector.sync({ mode, cursor, signal: options.signal })) {
            options.signal?.throwIfAborted();
            report.discovered++;
            report[item.event]++;
            if (item.event === 'unchanged') continue;
            const previous = !report.dry_run ? staged.items[item.external_id] ?? null : cursor.items[item.external_id] ?? null;
            let plan: HydrographImportPlan | null = null;
            let applied: Awaited<ReturnType<long_memory['applyImportPlan']>> | null = null;
            let retained: string[] = [];
            let staged_this_item = false;
            let staged_previous: { existed: boolean; value: SyncCursor['items'][string] | undefined; position: string | null; updated_at: number } | null = null;
            for (let attempt = 1; attempt <= retries + 1; attempt++) {
                try {
                    options.signal?.throwIfAborted();
                    if (!plan) {
                        const mapped = await connector.mapToHydrograph(item, {
                            connector_id: connector.id,
                            source_type: connector.source_type,
                            now: now(),
                            previous: previous ? { checksum: previous.checksum, node_ids: previous.node_ids, version: previous.version } : null,
                            default_permission: options.default_permission ?? public_permission(),
                            signal: options.signal,
                        });
                        options.signal?.throwIfAborted();
                        plan = options.transform_plan ? await options.transform_plan(mapped, item, { signal: options.signal }) : mapped;
                        options.signal?.throwIfAborted();
                        if (has_node_lookup(memory) && previous && item.event === 'updated') {
                            const prior_ids = new Set(previous.node_ids);
                            const replacements = new Map<string, string>();
                            for (const node of plan.nodes_to_create) {
                                if (!prior_ids.has(node.id)) continue;
                                options.signal?.throwIfAborted();
                                const existing = await load_node(memory, node.id);
                                const permission = existing?.contract.source_permission;
                                if (existing && existing.state.status === 'active' && existing.temporal.superseded_at === null
                                    && existing.content.raw === node.content && existing.metadata.checksum === node.checksum
                                    && JSON.stringify(permission) === JSON.stringify({ scope: node.permission.scope, user_ids: node.permission.user_ids, team_ids: node.permission.team_ids, project_ids: node.permission.project_ids, source_id: node.permission.source_id })) {
                                    replacements.set(node.key, node.id);
                                }
                            }
                            retained = [...replacements.values()];
                            if (retained.length) {
                                const retained_ids = new Set(retained);
                                plan = { ...plan,
                                    nodes_to_create: plan.nodes_to_create.filter((node) => !replacements.has(node.key)),
                                    edges_to_create: plan.edges_to_create.map((edge) => ({ ...edge, from: replacements.get(edge.from) ?? edge.from, to: replacements.get(edge.to) ?? edge.to })),
                                    deletion_or_supersession_actions: plan.deletion_or_supersession_actions.filter((action) => !retained_ids.has(action.target_node_id)),
                                    grounding_refs: plan.grounding_refs.filter((entry) => !replacements.has(entry.node_key)),
                                    contracts: plan.contracts.filter((entry) => !replacements.has(entry.node_key)),
                                };
                            }
                        }
                        if (report.plans.length < max_report_plans) report.plans.push(plan);
                        else report.plans_omitted++;
                    }
                    if (!report.dry_run) {
                        if (!applied) {
                            options.signal?.throwIfAborted();
                            applied = await memory.applyImportPlan(plan);
                            options.signal?.throwIfAborted();
                            report.applied_plans++;
                            report.node_ids.push(...applied.node_ids);
                            report.edge_ids.push(...applied.edge_ids);
                            report.world_ids.push(...applied.world_ids);
                        }
                        if (!staged_this_item) {
                            // A prior process may have committed the plan but crashed before saving the
                            // cursor. Replayed nodes then aren't newly created, so recover their planned
                            // ids only when the store confirms the matching node exists. Freshly created
                            // nodes and retained nodes already have confirmed ids and skip the expensive explain.
                            const created_ids = new Set(applied.node_ids);
                            const known_ids = new Set([...retained, ...created_ids]);
                            const recovered: string[] = [];
                            if (has_node_lookup(memory)) for (const node of plan.nodes_to_create) {
                                if (known_ids.has(node.id)) continue;
                                options.signal?.throwIfAborted();
                                const existing = await load_node(memory, node.id);
                                if (existing && existing.content.raw === node.content && existing.metadata.checksum === node.checksum && existing.state.status === 'active') recovered.push(node.id);
                            }
                            staged_previous = {
                                existed: Object.prototype.hasOwnProperty.call(staged.items, item.external_id),
                                value: staged.items[item.external_id],
                                position: staged.position,
                                updated_at: staged.updated_at,
                            };
                            staged.items[item.external_id] = {
                                checksum: plan.checksum,
                                version: item.document?.version ?? item.ref.version ?? plan.checksum,
                                node_ids: [...new Set([...applied.node_ids, ...retained, ...recovered])],
                                synced_at: now(),
                                deleted: item.event === 'deleted',
                                source_fingerprint: typeof item.ref.metadata.sync_fingerprint === 'string' ? item.ref.metadata.sync_fingerprint : undefined,
                            };
                            staged.position = item.id;
                            staged.updated_at = now();
                            dirty_item_ids.add(item.id);
                            dirty_count++;
                            staged_this_item = true;
                        }
                        if (dirty_count >= flush_interval) await flush_cursor();
                    }
                    break;
                } catch (error) {
                    if (is_abort_error(error, options.signal)) throw error;
                    if (!is_transient_error(error) || attempt > retries) {
                        if (staged_this_item && staged_previous) {
                            if (staged_previous.existed) staged.items[item.external_id] = staged_previous.value!;
                            else delete staged.items[item.external_id];
                            staged.position = staged_previous.position;
                            staged.updated_at = staged_previous.updated_at;
                            dirty_count = Math.max(0, dirty_count - 1);
                            dirty_item_ids.delete(item.id);
                            staged_this_item = false;
                        }
                        report.failures.push({ item_id: item.id, attempts: attempt, message: error instanceof Error ? error.message : String(error) });
                        break;
                    }
                }
            }
        }
        options.signal?.throwIfAborted();
        if (!report.dry_run && dirty_count > 0) {
            let flush_attempts = 0;
            let flush_error: unknown = null;
            for (let attempt = 1; attempt <= retries + 1; attempt++) {
                flush_attempts = attempt;
                try {
                    await flush_cursor();
                    flush_error = null;
                    break;
                } catch (error) {
                    flush_error = error;
                    if (is_abort_error(error, options.signal)) throw error;
                    if (!is_transient_error(error)) break;
                }
            }
            if (dirty_count > 0) {
                const message = flush_error instanceof Error ? flush_error.message : String(flush_error);
                for (const item_id of dirty_item_ids) report.failures.push({ item_id, attempts: flush_attempts, message });
                dirty_item_ids.clear();
                dirty_count = 0;
            }
        }
    } catch (error) {
        // Persist cursor progress for items committed before a stream failure, then propagate.
        if (!report.dry_run && dirty_count > 0) {
            try { await flush_cursor(); } catch { /* keep the original stream error */ }
        }
        throw error;
    }
    report.completed_at = now();
    return report;
}
