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
 *  file  : src/core/store.ts
 *  usage : defines the core-owned persistence seam
 */

import { createRequire } from 'node:module';
import { EdgeContext, type EdgeExecutionResult } from './edges/edge_context.js';
import { default_edge_registry, type EdgeRegistry } from './edges/edge_registry.js';
import { insert_edge } from './edges/edge_runtime.js';
import type { IngestResult } from './engine/ingest_engine.js';
import type { GroundedFact } from './grounding/exocortex.js';
import type { MemorySketches, MemorySketchOperation } from './math/sketches.js';
import type { Contradiction } from './types/contradiction.js';
import type { Entity } from './types/entity.js';
import type { HydroEdge } from './types/hydro_edge.js';
import type { HydroNode } from './types/hydro_node.js';
import type { World, WorldPlacement } from './types/world.js';
import type { SyncCursor } from './connectors/sync_cursor.js';

export type StoreKind = 'sqlite';

export type memory_maintenance_event = {
    kind: 'decay' | 'reinforce';
    at: number;
    node_ids: string[];
    details?: Record<string, unknown>;
};

export type NodeQueryOptions = {
    at: number;
    world_id?: string;
    limit?: number;
};

export type IntegrityIssue = {
    table: string;
    record_id: string;
    code: 'sqlite' | 'invalid_json' | 'hash_mismatch' | 'id_mismatch' | 'invalid_sketch' | 'dangling_edge';
    message: string;
};

export type IntegrityReport = {
    ok: boolean;
    checked_nodes: number;
    checked_edges: number;
    checked_sketches: number;
    issues: IntegrityIssue[];
    runtime_issue_summary?: {
        retained: number;
        total: number;
        dropped: number;
    };
};

export type space_quota_record = { memories: number | null; embeddings: number | null };
export type space_usage_record = { used_memories: number; used_embeddings: number };

export type AuditAppendEntry = {
    edge_id?: string | null;
    edge_type?: string | null;
    at: number;
    affected_node_ids: readonly string[];
    summary: string;
    audit_json?: unknown;
    payload?: unknown;
};

export type ExportNodePage = {
    items: Array<{ cursor: number; node: HydroNode }>;
    has_more: boolean;
    next_cursor: number | null;
};

export type ExportAuditPage = {
    items: Array<{ audit_id: number; edge_type: string | null; at: number; affected_node_ids: string[] }>;
    has_more: boolean;
};

export type PruneOptions = {
    before?: number;
    max_rows?: number;
};

export type PurgeResult = {
    nodes: number;
    edges: number;
    contradictions: number;
    world_node_refs: number;
    world_edge_refs: number;
};

export type KeysetNodesResult = {
    nodes: HydroNode[];
    has_more: boolean;
    next_cursor: string | null;
};

export interface MemoryStore {
    readonly kind: StoreKind;
    transaction<T>(operation: () => T): T;
    save_node(node: HydroNode): void;
    load_node(node_id: string): HydroNode | null;
    load_nodes(): HydroNode[];
    load_nodes_by_ids(node_ids: readonly string[]): HydroNode[];
    load_edge(edge_id: string): HydroEdge | null;
    load_edges(): HydroEdge[];
    load_nodes_by_id_keyset(options: {
        after_id?: string;
        limit: number;
        world_ids?: readonly string[] | null;
    }): KeysetNodesResult;
    save_batch(nodes: readonly HydroNode[], edges?: readonly HydroEdge[]): void;
    persist_maintenance(nodes: readonly HydroNode[], event: memory_maintenance_event): void;
    persist_ingest(result: IngestResult): void;
    execute_edge_transaction(edge: HydroEdge, registry?: EdgeRegistry): EdgeExecutionResult;
    save_edge(edge: HydroEdge): void;
    save_contradiction(contradiction: Contradiction): void;
    append_audit(entry: AuditAppendEntry): void;
    query_current_truth(options: NodeQueryOptions): HydroNode[];
    query_historical_truth(options: NodeQueryOptions): HydroNode[];
    save_world(world: World, sync_references?: boolean): void;
    load_worlds(): World[];
    add_world_node_ref(world_id: string, node_id: string): void;
    add_world_edge_ref(world_id: string, edge_id: string): void;
    load_placements(): WorldPlacement[];
    save_placements(placements: readonly WorldPlacement[]): void;
    load_entities(): Entity[];
    save_entity(entity: Entity): void;
    load_grounded_facts(): GroundedFact[];
    save_grounded_fact(fact: GroundedFact): void;
    get_embedding_cache(key: string): number[] | null;
    set_embedding_cache(key: string, vector: readonly number[], capacity: number): void;
    get_space_quota(): space_quota_record;
    get_space_usage(): space_usage_record;
    set_space_quota(quota: space_quota_record): void;
    get_connector_cursor(key: string): SyncCursor | null;
    set_connector_cursor(key: string, cursor: SyncCursor): void;
    save_sketch_state(key: string, sketches: MemorySketches, at?: number): void;
    save_sketch_operations(key: string, operations: readonly MemorySketchOperation[], at: number): void;
    load_sketch_state(key: string): MemorySketches | null;
    compact_sketch_state(key: string, at?: number): number;
    compact_sketch_states(at?: number): { pruned: number; compacted: number };
    prune_audit_log(options: PruneOptions): number;
    prune_cold_logs(options: PruneOptions): number;
    export_nodes_page(after: number, limit: number): ExportNodePage;
    export_audit_page(after: number, limit: number): ExportAuditPage;
    purge_nodes(node_ids: readonly string[]): PurgeResult;
    append_cold_log(payload: unknown, event_id?: string, recorded_at?: number): number;
    check_integrity(): IntegrityReport;
    close(): void;
}

export type StoreFactoryOptions = {
    path: string;
    tenant_id: string;
    user_id: string;
    readonly: boolean;
    file_must_exist: boolean;
    startup_integrity_check: boolean;
    sketch_operation_compaction_threshold: number;
    now: () => number;
};

export type StoreFactory = (options: StoreFactoryOptions) => MemoryStore;

let default_store_factory: StoreFactory | null = null;

// Loaded lazily so core does not statically depend on the concrete SQLite store.
export function default_sqlite_store_factory(options: StoreFactoryOptions): MemoryStore {
    if (!default_store_factory) {
        const require = createRequire(import.meta.url);
        const module = require('../stores/sqlite/sqlite_store.js') as {
            SqliteStore: new (path: string, options: Record<string, unknown>) => MemoryStore;
        };
        default_store_factory = (factory_options) => new module.SqliteStore(factory_options.path, {
            tenant_id: factory_options.tenant_id,
            user_id: factory_options.user_id,
            readonly: factory_options.readonly,
            file_must_exist: factory_options.file_must_exist,
            startup_integrity_check: factory_options.startup_integrity_check,
            sketch_operation_compaction_threshold: factory_options.sketch_operation_compaction_threshold,
            now: factory_options.now,
        });
    }
    return default_store_factory(options);
}

export function execute_edge_transaction(
    store: MemoryStore,
    edge: HydroEdge,
    registry: EdgeRegistry = default_edge_registry(),
): EdgeExecutionResult {
    return store.transaction(() => {
        const from = store.load_node(edge.from);
        const to = store.load_node(edge.to);
        if (!from || !to) throw new Error(`edge endpoints must be valid stored nodes: ${edge.from}, ${edge.to}`);
        const context = new EdgeContext({ now: edge.temporal.recorded_at, nodes: [from, to] });
        const result = insert_edge(edge, context, registry);
        for (const node of context.node_list()) store.save_node(node);
        store.save_edge(edge);
        for (const contradiction of context.unresolved_contradictions()) store.save_contradiction(contradiction);
        store.append_audit({
            edge_id: result.audit.edge_id,
            edge_type: result.audit.edge_type,
            at: result.audit.at,
            affected_node_ids: result.audit.affected_node_ids,
            summary: result.audit.summary,
            audit_json: result.audit,
        });
        return result;
    });
}
