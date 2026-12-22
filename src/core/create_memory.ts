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
 *  file  : src/core/create_memory.ts
 *  usage : implements the LongMemory create memory component
 */


import { IngestEngine, IngestTransaction, sketch_operations_for, type IngestResult, type MemoryEvent } from './engine/index.js';
import { EdgeContext } from './edges/edge_context.js';
import { insert_edge } from './edges/edge_runtime.js';
import { hydrograph_invariants } from './invariants.js';
import { MemorySketches, type MemorySketchOperation } from './math/sketches.js';
import { create_hydro_edge, DurableGraph } from './memory/durable_graph.js';
import { decay_node, project_node_decay, reinforce_node, type decay_policy, type decay_tier } from './memory/decay_engine.js';
import { InMemoryRecallIndex } from './recall/candidate_selection.js';
import { associative_recall, associative_policy_from_env, type AssociativeRecallResult, type associative_policy } from './recall/associative_recall.js';
import { grounded_recall, type GroundedRecallResult } from './recall/grounded_recall.js';
import { historical_recall, type HistoricalRecallResult } from './recall/historical_recall.js';
import { strict_recall, type StrictRecallResult } from './recall/strict_recall.js';
import { can_access_node } from './recall/mode_gates.js';
import { redact_entity_context, type Entity, type EntityMention } from './types/entity.js';
import type { HydroEdge } from './types/hydro_edge.js';
import type { HydroNode } from './types/hydro_node.js';
import type { GateContext } from './types/recall_mode.js';
import type { World } from './types/world.js';
import { manual_provenance } from './types/provenance.js';
import type { HydrographImportPlan, hydrograph_import_result, planned_edge } from './connectors/source_event.js';
import { permission_contract } from './connectors/permission.js';
import { EntityResolver } from './resolver/entity_resolver.js';
import { WorldGraph } from './worlds/recursive_world.js';
import { InMemoryWorldDB, type WorldDBAdapter } from './grounding/worlddb_adapter.js';
import { default_sqlite_store_factory, type MemoryStore, type PruneOptions, type StoreFactory } from './store.js';
import { resolve_multilingual_entity } from './i18n/multilingual_entity_resolver.js';
import { format_crosslingual_recall, type crosslingual_recall_query, type crosslingual_recall_result, type translation_provider } from './i18n/crosslingual_recall.js';
import { detect_language, type language_code } from './i18n/language_detection.js';
import { deterministic_multilingual_embeddings, type multilingual_embedding_provider } from './i18n/multilingual_embeddings.js';
import { sha256_hex } from './hash/content_hash.js';
import type { embedding_context } from './embeddings/types.js';

export type memory_store_kind = 'memory' | 'sqlite';
export type recall_mode = 'strict' | 'historical' | 'associative' | 'world_grounded';
export type memory_event = MemoryEvent;
export type ingest_result = IngestResult;

export type embedding_provider = {
    embed(text: string, context?: embedding_context): number[] | Promise<number[]>;
};

export type retention_config = {
    audit?: PruneOptions;
    cold_logs?: PruneOptions;
};

export type memory_config = {
    store?: memory_store_kind;
    db_path?: string;
    readonly?: boolean;
    store_factory?: StoreFactory;
    startup_integrity_check?: boolean;
    sketch_operation_compaction_threshold?: number;
    worlddb?: WorldDBAdapter;
    audit_retention?: PruneOptions;
    cold_log_retention?: PruneOptions;
    retention?: retention_config;
    embedding_provider?: embedding_provider | ((text: string) => number[] | Promise<number[]>);
    embedding_dimension?: number;
    embedding_cache_size?: number;
    default_world?: string;
    max_context_tokens?: number;
    strict_confidence_threshold?: number;
    grounding_threshold?: number;
    enable_cold_log?: boolean;
    enable_consolidation?: boolean;
    benchmark_mode?: boolean;
    tenant_id?: string;
    user_id?: string;
    default_language?: language_code;
    output_language?: language_code;
    preserve_original_text?: boolean;
    enable_translation?: boolean;
    translation_provider?: translation_provider;
    enable_transliteration?: boolean;
    multilingual_embedding_provider?: multilingual_embedding_provider;
    fallback_language?: language_code;
    decay_policy?: Partial<decay_policy>;
    associative_policy?: Partial<associative_policy>;
    now?: () => number;
};

export type decay_cycle_params = {
    now?: number;
    world_id?: string;
    limit?: number;
    after_id?: string;
    min_change?: number;
};

export type decay_cycle_result = {
    at: number;
    scanned: number;
    updated: number;
    node_ids: string[];
    next_cursor: string | null;
    complete: boolean;
    tiers: Record<decay_tier, number>;
};

export type reinforcement_params = {
    at?: number;
    amount?: number;
};

export type public_recall_query = {
    text: string;
    mode?: recall_mode;
    now?: number;
    at?: number;
    valid_time?: number;
    recorded_time?: number;
    world_id?: string;
    entity_names?: string[];
    vector?: number[] | null;
    k?: number;
    token_budget?: number;
    min_confidence?: number;
    min_freshness?: number;
    min_source_reliability?: number;
    grounding_threshold?: number;
    permission_context?: GateContext['permission_context'];
};

export type memory_explanation = {
    id: string;
    node: HydroNode | null;
    incoming_edges: HydroEdge[];
    outgoing_edges: HydroEdge[];
    ingest: IngestResult | null;
};

export type world_list_params = {
    parent_world_id?: string | null;
    zone?: World['zone'];
    limit?: number;
};

export type timeline_params = {
    project_id?: string;
    text?: string;
    now?: number;
    valid_time?: number;
    recorded_time?: number;
    world_id?: string;
    entity_names?: string[];
    permission_context?: GateContext['permission_context'];
};

export type memory_stats = {
    store: memory_store_kind;
    nodes: number;
    edges: number;
    worlds: number;
    entities: number;
    grounded_facts: number;
    working_memory: number;
    cold_log_enabled: boolean;
    consolidation_enabled: boolean;
    closed: boolean;
    efficiency: {
        scope: 'instance_lifetime';
        embedding_cache: { memory_hits: number; memory_misses: number; persistent_hits: number; persistent_misses: number; hit_rate: number | null; persistent_hit_rate: number | null };
        context: { packets: number; estimated_tokens_omitted: number };
        recall: { packets: number; estimated_tokens_omitted: number; superseded_session_turns_filtered: number; other_session_turns_filtered: number };
        archived_session_turns: number;
    };
};

export type space_quota = { memories: number | null; embeddings: number | null };
export type space_quota_usage = space_quota & { used_memories: number; used_embeddings: number };
export type purge_nodes_result = {
    nodes: number;
    edges: number;
    contradictions: number;
    world_node_refs: number;
    world_edge_refs: number;
    placements: number;
};

export interface long_memory {
    ingest(event: MemoryEvent): Promise<IngestResult>;
    recall(query: public_recall_query): Promise<StrictRecallResult | HistoricalRecallResult | AssociativeRecallResult | GroundedRecallResult>;
    explain(id: string): Promise<memory_explanation>;
    loadNode(id: string): Promise<HydroNode | null>;
    getNode(id: string): Promise<HydroNode | null>;
    getWorld(id: string): Promise<World | null>;
    listWorlds(params?: world_list_params): Promise<World[]>;
    getEntity(id: string): Promise<Entity | null>;
    resolveEntity(input: EntityMention): Promise<ReturnType<IngestEngine['resolver']['resolve']>>;
    getTimeline(params?: timeline_params): Promise<HistoricalRecallResult>;
    getStats(permission_context?: NonNullable<GateContext['permission_context']>): Promise<memory_stats>;
    getSpaceQuota(): Promise<space_quota_usage>;
    setSpaceQuota(quota: space_quota): Promise<void>;
    exportSpaceRecords(options: { permission_context?: GateContext['permission_context']; unrestricted?: boolean; limit: number; node_after?: number; audit_after?: number; node_done?: boolean; audit_done?: boolean }): Promise<{
        provenance: Array<{ node_id: string; provenance: HydroNode['provenance']; connector_provenance: unknown }>;
        audit: Array<{ id: number; kind: string | null; at: number; affected_node_ids: string[] }>;
        next_node_after: number | null; next_audit_after: number | null;
    }>;
    recordContextSavings?(estimated_tokens_omitted: number): void;
    getConnectorCursor?(key: string): Promise<import('./connectors/sync_cursor.js').SyncCursor | null>;
    setConnectorCursor?(key: string, cursor: import('./connectors/sync_cursor.js').SyncCursor): Promise<void>;
    recallMultilingual(query: crosslingual_recall_query): Promise<crosslingual_recall_result>;
    applyImportPlan(plan: HydrographImportPlan): Promise<hydrograph_import_result>;
    // The vector applyImportPlan stores for a planned node with this content: the same provider,
    // fallback and cache, and the same errors on a closed or read-only store. Passing it as the
    // node's `vector` lets a caller embed before it builds the plan.
    embedImportContent(content: string): Promise<number[] | null>;
    runDecay(params?: decay_cycle_params): Promise<decay_cycle_result>;
    reinforce(id: string, params?: reinforcement_params): Promise<HydroNode>;
    pruneAuditLog(options?: PruneOptions): Promise<{ removed: number }>;
    pruneColdLogs(options?: PruneOptions): Promise<{ removed: number }>;
    compactSketches(at?: number): Promise<{ pruned: number; compacted: number }>;
    purgeNodes(node_ids: readonly string[]): Promise<purge_nodes_result>;
    close(): Promise<void>;
    status(): { name: 'longmemory-hydrograph'; phase: 'phase-19-public-api'; ready: boolean; store: memory_store_kind };
    invariants(): readonly string[];
}

const defaults: Required<Pick<memory_config,
    'store' | 'db_path' | 'default_world' | 'max_context_tokens' |
    'strict_confidence_threshold' | 'grounding_threshold' | 'enable_cold_log' | 'embedding_dimension' | 'embedding_cache_size' |
    'enable_consolidation' | 'benchmark_mode' | 'tenant_id' | 'user_id'
    | 'default_language' | 'preserve_original_text' | 'enable_translation' | 'enable_transliteration' | 'fallback_language'
    | 'startup_integrity_check' | 'sketch_operation_compaction_threshold'
>> = {
    store: 'memory',
    db_path: './longmemory.db',
    default_world: 'memory',
    max_context_tokens: 2048,
    strict_confidence_threshold: 0.5,
    grounding_threshold: 0.6,
    enable_cold_log: false,
    enable_consolidation: false,
    benchmark_mode: false,
    tenant_id: 'default',
    user_id: 'default',
    embedding_dimension: 8,
    embedding_cache_size: 2_048,
    default_language: 'en',
    preserve_original_text: true,
    enable_translation: false,
    enable_transliteration: true,
    fallback_language: 'en',
    startup_integrity_check: false,
    sketch_operation_compaction_threshold: 512,
};

function validate_prune_options(options: PruneOptions | undefined, label: string): void {
    if (!options) return;
    if (options.before !== undefined && !Number.isFinite(options.before)) throw new Error(`${label} before must be finite`);
    if (options.max_rows !== undefined && (!Number.isSafeInteger(options.max_rows) || options.max_rows < 0)) {
        throw new Error(`${label} max_rows must be a non-negative safe integer`);
    }
}

const connector_world_key = (connector_id: string, key: string) => `${connector_id}\u0000${key}`;

class bounded_embedding_cache {
    private readonly values = new Map<string, Promise<number[] | null>>();
    hits = 0;
    misses = 0;

    constructor(private readonly capacity: number) { }

    async get(key: string, load: () => number[] | null | Promise<number[] | null>, retain: () => boolean = () => true): Promise<number[] | null> {
        if (this.capacity === 0) { this.misses++; return load(); }
        const cached = this.values.get(key);
        if (cached) {
            this.hits++;
            this.values.delete(key);
            this.values.set(key, cached);
            const vector = await cached;
            return vector ? [...vector] : null;
        }
        this.misses++;
        const pending = Promise.resolve(load()).then((vector) => vector ? [...vector] : null);
        this.values.set(key, pending);
        while (this.values.size > this.capacity) this.values.delete(this.values.keys().next().value as string);
        try {
            const vector = await pending;
            if (!retain() && this.values.get(key) === pending) this.values.delete(key);
            return vector ? [...vector] : null;
        } catch (error) {
            if (this.values.get(key) === pending) this.values.delete(key);
            throw error;
        }
    }
}

const embed = async (
    provider: memory_config['embedding_provider'],
    multilingual: multilingual_embedding_provider,
    cache: bounded_embedding_cache,
    text: string,
    language: language_code,
    purpose: embedding_context['purpose'],
    persistent_cache?: embedding_context['cache'],
): Promise<number[] | null> => {
    let fallback = false;
    return cache.get(`${purpose ?? 'document'}:${language}:${sha256_hex(text)}`, async () => {
    if (provider) return typeof provider === 'function' ? provider(text) : provider.embed(text, { language, purpose, cache: persistent_cache, on_fallback: () => { fallback = true; } });
    return multilingual.embed(text, language);
    }, () => !fallback);
};

export function create_memory(config: memory_config = {}): long_memory {
    const cfg = { ...defaults, ...config };
    const clock = config.now ?? (() => Date.now());
    if (!Number.isSafeInteger(cfg.embedding_cache_size) || cfg.embedding_cache_size < 0) throw new Error('embedding_cache_size must be a non-negative safe integer');
    if (!Number.isSafeInteger(cfg.sketch_operation_compaction_threshold) || cfg.sketch_operation_compaction_threshold < 0) {
        throw new Error('sketch_operation_compaction_threshold must be a non-negative safe integer');
    }
    const audit_retention = config.audit_retention ?? config.retention?.audit;
    const cold_log_retention = config.cold_log_retention ?? config.retention?.cold_logs;
    validate_prune_options(audit_retention, 'audit_retention');
    validate_prune_options(cold_log_retention, 'cold_log_retention');
    // live env edits never reach an already-open instance; re-create to pick up new flags.
    const recall_policy = associative_policy_from_env(process.env, config.associative_policy);
    const multilingual_embeddings = config.multilingual_embedding_provider ?? new deterministic_multilingual_embeddings(cfg.embedding_dimension);
    const embedding_cache = new bounded_embedding_cache(cfg.embedding_cache_size);
    const persistent_stats = { hits: 0, misses: 0 };
    const context_stats = { packets: 0, estimated_tokens_omitted: 0 };
    const recall_stats = { packets: 0, estimated_tokens_omitted: 0, superseded_session_turns_filtered: 0, other_session_turns_filtered: 0 };
    const connector_cursors = new Map<string, import('./connectors/sync_cursor.js').SyncCursor>();
    const factory = config.store_factory ?? default_sqlite_store_factory;
    const store: MemoryStore | null = cfg.store === 'sqlite'
        ? factory({
            path: cfg.db_path,
            tenant_id: cfg.tenant_id,
            user_id: cfg.user_id,
            readonly: config.readonly ?? false,
            file_must_exist: config.readonly ?? false,
            startup_integrity_check: cfg.startup_integrity_check,
            sketch_operation_compaction_threshold: cfg.sketch_operation_compaction_threshold,
            now: clock,
        })
        : null;
    const persistent_cache: embedding_context['cache'] | undefined = store && cfg.embedding_cache_size > 0 ? {
        get(key) {
            try {
                const vector = store!.get_embedding_cache(key);
                if (!vector) { persistent_stats.misses++; return null; }
                if (vector.length === cfg.embedding_dimension && vector.every((n) => typeof n === 'number' && Number.isFinite(n))) {
                    persistent_stats.hits++;
                    return vector;
                }
                persistent_stats.misses++;
                return null;
            } catch { persistent_stats.misses++; return null; }
        },
        set(key, vector) {
            if (config.readonly) return;
            store!.set_embedding_cache(key, vector, cfg.embedding_cache_size);
        },
    } : undefined;

    const recovered_nodes = store?.load_nodes() ?? [];
    const recovered_edges = store?.load_edges() ?? [];
    const recovered_worlds = store?.load_worlds() ?? [];
    const recovered_placements = store?.load_placements() ?? [];
    const graph = new DurableGraph();
    const index = new InMemoryRecallIndex([]);
    const resolver = new EntityResolver({ now: clock });
    const worlddb: WorldDBAdapter = config.worlddb ?? new InMemoryWorldDB(clock);
    const recovered_sketches = store?.load_sketch_state('global');
    const sketches = recovered_sketches?.options.vector_dimension === cfg.embedding_dimension
        ? recovered_sketches
        : new MemorySketches({ vector_dimension: cfg.embedding_dimension });
    // The operation log replays onto the stored snapshot, so a snapshot the engine did not adopt (missing,
    // or in another embedding dimension) is replaced before any operation in this dimension is appended.
    if (store && sketches !== recovered_sketches && config.readonly !== true) store.save_sketch_state('global', sketches);
    const worlds = new WorldGraph({ now: clock, dim: sketches.options.vector_dimension });
    for (const node of recovered_nodes) {
        graph.apply_node_version(node);
        index.add(node);
    }
    for (const edge of recovered_edges) graph.add_edge(edge);
    for (const entity of store?.load_entities() ?? []) resolver.register_entity(entity);
    for (const fact of store?.load_grounded_facts() ?? []) worlddb.upsert?.(fact);
    if (recovered_worlds.length > 0) {
        const legacy_placements = recovered_nodes.map((node) => ({
            node_id: node.id,
            from_world_id: null,
            to_world_id: node.world.world_id,
            at: node.temporal.recorded_at,
        }));
        // Persisted placements are authoritative; older databases without the table fall back
        // to synthesizing initial placements, and any node missing a persisted row is backfilled.
        const persisted_nodes = new Set(recovered_placements.map((placement) => placement.node_id));
        const placement_history = [
            ...recovered_placements,
            ...legacy_placements.filter((placement) => !persisted_nodes.has(placement.node_id)),
        ];
        const primary_world_of = new Map(recovered_nodes.map((node) => [node.id, node.world.world_id]));
        for (const placement of placement_history) primary_world_of.set(placement.node_id, placement.to_world_id);
        worlds.restore({
            worlds: new Map(recovered_worlds.map((world) => [world.id, world])),
            primary_world_of,
            placement_history,
        });
    }
    const engine = new IngestEngine({
        graph,
        index,
        resolver,
        worlds,
        worlddb,
        sketches,
        now: clock,
        auto_consolidate: cfg.enable_consolidation,
    });

    const traces = new Map<string, IngestResult>();
    let closed = false;
    const ensure_open = () => {
        if (closed) throw new Error('longmemory instance is closed');
    };
    const assert_importable = () => {
        ensure_open();
        if (config.readonly === true) throw new Error('connector import is unavailable in readonly mode');
    };
    const assert_writable = (feature: string) => {
        ensure_open();
        if (config.readonly === true) throw new Error(`${feature} is unavailable in readonly mode`);
    };
    const apply_retention = () => {
        if (!store || config.readonly === true) return;
        if (audit_retention) store.prune_audit_log(audit_retention);
        if (cold_log_retention) store.prune_cold_logs(cold_log_retention);
    };
    const embed_import_content = (content: string) =>
        embed(cfg.embedding_provider, multilingual_embeddings, embedding_cache, content, detect_language(content).language ?? cfg.default_language, 'document', persistent_cache);
    const deps = () => ({
        index: engine.index,
        world_graph: engine.worlds,
        resolver: engine.resolver,
        get_node: (id: string) => engine.graph.get_node(id),
        contradiction_pressure_of: (id: string) => engine.graph.get_node(id)?.state.status === 'contradicted' ? 1 : 0,
        unresolved_contradiction: (id: string) => engine.graph.get_node(id)?.state.status === 'contradicted',
        sketch_relevance_of: (_node: HydroNode, terms: readonly string[]) => engine.sketches.relevance('patterns', terms),
        decay_policy: cfg.decay_policy,
    });

    const commit_node_versions = (
        nodes: readonly HydroNode[],
        event: { kind: 'decay' | 'reinforce'; at: number; details?: Record<string, unknown> },
    ) => {
        if (!nodes.length) return;
        const graph_checkpoint = engine.graph.checkpoint();
        const index_checkpoint = engine.index.checkpoint();
        try {
            const versions = nodes.map((node) => engine.graph.apply_node_version(node));
            for (const node of versions) engine.index.add(node);
            store?.persist_maintenance(versions, { ...event, node_ids: versions.map((node) => node.id) });
            engine.graph.commit(graph_checkpoint);
            engine.index.commit(index_checkpoint);
        } catch (error) {
            engine.graph.rollback(graph_checkpoint);
            engine.index.rollback(index_checkpoint);
            throw error;
        }
    };

    const import_transaction = () => new IngestTransaction({
        graph: engine.graph,
        resolver: engine.resolver,
        worlds: engine.worlds,
        worlddb: engine.worlddb,
        index: engine.index,
        sketches: engine.sketches,
        working: engine.working,
    });

    const import_edge = (edge: planned_edge, node_ids: Map<string, string>, context: EdgeContext) => {
        const from = node_ids.get(edge.from) ?? edge.from;
        const to = node_ids.get(edge.to) ?? edge.to;
        const hydro_edge = create_hydro_edge({
            from,
            to,
            type: edge.type,
            confidence: edge.confidence,
            weight: edge.weight,
            temporal: {
                valid_from: edge.valid_from,
                valid_to: edge.valid_to,
                observed_at: edge.observed_at,
                recorded_at: edge.recorded_at,
            },
            handler: { handler: edge.type, params: { connector_edge_key: edge.key, ...edge.metadata } },
            provenance: manual_provenance(`connector:${edge.key}`, edge.recorded_at),
        });
        insert_edge(hydro_edge, context, engine.edge_registry);
        return hydro_edge;
    };

    const api: long_memory = {
        async ingest(event) {
            ensure_open();
            const language = event.language ?? detect_language(event.text).language ?? cfg.default_language;
            let translated_text = event.translated_text ?? null;
            let translation_provenance = event.translation_provenance ?? null;
            const translation_target = cfg.output_language;
            const translation_allowed = event.contract?.translation_allowed !== false && event.contract?.preserve_exact_language !== true;
            if (!translated_text && cfg.enable_translation && cfg.translation_provider && translation_target && translation_target !== language && translation_allowed) {
                const translated = await cfg.translation_provider.translate(event.text, language, translation_target);
                translated_text = translated.text;
                translation_provenance = {
                    provider: translated.provider ?? cfg.translation_provider.name ?? 'translation-provider',
                    target_language: translation_target,
                    confidence: translated.confidence,
                    derived_at: event.at ?? clock(),
                    source_text_hash: sha256_hex(event.text),
                };
            }
            // undefined auto-embeds; an explicit null means "no vector" and skips the provider.
            const vector = event.vector !== undefined
                ? event.vector
                : await embed(cfg.embedding_provider, multilingual_embeddings, embedding_cache, event.text, language, 'document', persistent_cache);
            const result = import_transaction().run(() => {
            const result = engine.ingest({
                ...event,
                world: event.world ?? cfg.default_world,
                vector,
                language,
                locale: event.locale,
                translated_text,
                translation_provenance,
                enable_transliteration: cfg.enable_transliteration,
            });
            if (store) {
                store.transaction(() => {
                    store.persist_ingest(result);
                    const worlds = new Map(result.diff.world_ids
                        .flatMap((world_id) => engine.worlds.get_world_path(world_id))
                        .map((world) => [world.id, world]));
                    for (const world of worlds.values()) store.save_world(world, false);
                    for (const node_id of result.diff.created_node_ids) {
                        const node = engine.graph.get_node(node_id);
                        if (node) store.add_world_node_ref(node.world.world_id, node.id);
                    }
                    for (const edge of result.edges) {
                        const source = engine.graph.get_node(edge.from);
                        if (source) store.add_world_edge_ref(source.world.world_id, edge.id);
                    }
                    for (const entity_id of new Set(result.diff.resolved_entities.map((item) => item.id))) {
                        const entity = engine.resolver.get_entity(entity_id);
                        if (entity) store.save_entity(entity);
                    }
                    for (const ref of new Set(result.diff.worlddb_refs)) {
                        const fact = engine.worlddb.get(ref);
                        if (fact) store.save_grounded_fact(fact);
                    }
                    store.save_placements(engine.worlds.placement_history_list());
                    if (cfg.enable_cold_log) store.append_cold_log(event, event.id, event.at);
                    apply_retention();
                });
            }
            return result;
            });
            for (const node of result.changed_nodes) traces.set(node.id, result);
            return result;
        },
        async recall(query) {
            ensure_open();
            const now = query.now ?? clock();
            const mode = query.mode ?? 'strict';
            if (mode === 'historical') {
                return historical_recall({
                    text: query.text,
                    now,
                    valid_time: query.valid_time ?? query.at,
                    recorded_time: query.recorded_time,
                    world_id: query.world_id,
                    entity_names: query.entity_names,
                    permission_context: query.permission_context,
                }, { ...deps(), supersedes_edges: engine.graph.edges_of_type('supersedes') });
            }
            if (mode === 'world_grounded') {
                return grounded_recall({
                    text: query.text, now, world_id: query.world_id,
                    entity_names: query.entity_names, k: query.k,
                    token_budget: query.token_budget ?? cfg.max_context_tokens,
                    min_freshness: query.min_freshness,
                    min_source_reliability: query.min_source_reliability,
                    grounding_threshold: query.grounding_threshold ?? cfg.grounding_threshold,
                    permission_context: query.permission_context,
                }, { ...deps(), worlddb: engine.worlddb, grounds_edges: engine.graph.edges_of_type('grounds') });
            }
            const query_language = detect_language(query.text).language;
            const vector = query.vector !== undefined
                ? query.vector
                : await embed(cfg.embedding_provider, multilingual_embeddings, embedding_cache, query.text, query_language, 'query', persistent_cache);
            if (mode === 'associative') {
                const result = associative_recall({
                    text: query.text, now, at: query.at, world_id: query.world_id,
                    entity_names: query.entity_names, vector, k: query.k,
                    token_budget: query.token_budget ?? cfg.max_context_tokens,
                    min_confidence: query.min_confidence,
                    permission_context: query.permission_context,
                }, {
                    ...deps(),
                    edges: engine.graph.edge_view(),
                    refers_to_edges: engine.graph.edges_of_type('refers_to'),
                    supersedes_edges: engine.graph.edges_of_type('supersedes'),
                }, recall_policy);
                recall_stats.packets++;
                recall_stats.estimated_tokens_omitted += result.context.estimated_tokens_omitted;
                return result;
            }
            const result = strict_recall({
                text: query.text, now, at: query.at, world_id: query.world_id,
                entity_names: query.entity_names, vector, k: query.k,
                token_budget: query.token_budget ?? cfg.max_context_tokens,
                min_confidence: query.min_confidence ?? cfg.strict_confidence_threshold,
                permission_context: query.permission_context,
            }, deps());
            recall_stats.packets++;
            recall_stats.estimated_tokens_omitted += result.context.estimated_tokens_omitted;
            recall_stats.superseded_session_turns_filtered += engine.index.count_readable_archived(result.trace.selected_worlds, { now, permission_context: query.permission_context });
            for (const candidate of result.trace.candidates) {
                if (candidate.accepted) continue;
                const node = engine.graph.get_node(candidate.id);
                if (!node || node.metadata.project_event_kind !== 'session_turn' || !can_access_node(node, { now, permission_context: query.permission_context }).allowed) continue;
                if (candidate.reasons.includes('superseded')) recall_stats.superseded_session_turns_filtered++;
                else recall_stats.other_session_turns_filtered++;
            }
            return result;
        },
        async explain(id) {
            ensure_open();
            return {
                id,
                node: engine.graph.get_node(id) ?? store?.load_node(id) ?? null,
                incoming_edges: engine.graph.incoming_edges(id),
                outgoing_edges: engine.graph.outgoing_edges(id),
                ingest: traces.get(id) ?? null,
            };
        },
        async loadNode(id) {
            ensure_open();
            return engine.graph.get_node(id) ?? store?.load_node(id) ?? null;
        },
        async getNode(id) {
            return api.loadNode(id);
        },
        async getWorld(id) {
            ensure_open();
            return engine.worlds.get_world(id) ?? null;
        },
        async listWorlds(params = {}) {
            ensure_open();
            return engine.worlds.world_list()
                .filter((world) => params.parent_world_id === undefined || world.parent_world_id === params.parent_world_id)
                .filter((world) => params.zone === undefined || world.zone === params.zone)
                .sort((left, right) => left.scope_path.join('/').localeCompare(right.scope_path.join('/')))
                .slice(0, params.limit ?? Number.POSITIVE_INFINITY);
        },
        async getEntity(id) {
            ensure_open();
            const entity = engine.resolver.get_entity(id);
            return entity ? redact_entity_context(entity) : null;
        },
        async resolveEntity(input) {
            ensure_open();
            const result = resolve_multilingual_entity(engine.resolver, input);
            if (store) store.save_entity(result.entity);
            return result;
        },
        async getTimeline(params = {}) {
            ensure_open();
            return historical_recall({
                text: params.text ?? '',
                now: params.now ?? clock(),
                valid_time: params.valid_time,
                recorded_time: params.recorded_time,
                world_id: params.world_id,
                project_id: params.project_id,
                entity_names: params.entity_names,
                permission_context: params.permission_context,
            }, { ...deps(), supersedes_edges: engine.graph.edges_of_type('supersedes') });
        },
        async getStats(permission_context) {
            const memory_cache_lookups = embedding_cache.hits + embedding_cache.misses;
            const persistent_cache_lookups = persistent_stats.hits + persistent_stats.misses;
            let nodes = engine.graph.node_count();
            let edges = engine.graph.edge_count();
            let worlds = engine.worlds.world_list().length;
            let entities = engine.resolver.entity_list().length;
            if (permission_context) {
                const at = clock();
                const visible = new Set<string>();
                for (const node of engine.graph.node_list()) {
                    if (can_access_node(node, { now: at, permission_context }).allowed) visible.add(node.id);
                }
                nodes = visible.size;
                edges = engine.graph.edge_list().filter((edge) => visible.has(edge.from) && visible.has(edge.to)).length;
                const projects = new Set(permission_context.project_ids ?? []);
                const visible_worlds = engine.worlds.world_list().filter((world) => {
                    if (projects.size === 0) return true;
                    const project = typeof world.metadata.project_id === 'string' ? world.metadata.project_id : null;
                    return project === null || projects.has(project);
                });
                worlds = visible_worlds.length;
                const world_ids = new Set(visible_worlds.map((world) => world.id));
                entities = engine.resolver.entity_list().filter((entity) => entity.world_ids.some((id) => world_ids.has(id))).length;
            }
            return {
                store: cfg.store,
                nodes,
                edges,
                worlds,
                entities,
                grounded_facts: engine.worlddb.size?.() ?? 0,
                working_memory: engine.working.size,
                cold_log_enabled: cfg.enable_cold_log,
                consolidation_enabled: cfg.enable_consolidation,
                closed,
                efficiency: {
                    scope: 'instance_lifetime' as const,
                    context: { ...context_stats },
                    recall: { ...recall_stats },
                    archived_session_turns: engine.index.archived_session_turns,
                    embedding_cache: {
                        memory_hits: embedding_cache.hits,
                        memory_misses: embedding_cache.misses,
                        persistent_hits: persistent_stats.hits,
                        persistent_misses: persistent_stats.misses,
                        hit_rate: memory_cache_lookups === 0 ? null : embedding_cache.hits / memory_cache_lookups,
                        persistent_hit_rate: persistent_cache_lookups === 0 ? null : persistent_stats.hits / persistent_cache_lookups,
                    },
                },
            };
        },
        recordContextSavings(estimated_tokens_omitted) {
            context_stats.packets++;
            context_stats.estimated_tokens_omitted += Math.max(0, estimated_tokens_omitted);
        },
        async getSpaceQuota() {
            ensure_open();
            if (!store) throw new Error('space quotas require a SQLite store');
            return { ...store.get_space_quota(), ...store.get_space_usage() };
        },
        async exportSpaceRecords(options) {
            ensure_open();
            if (!store) throw new Error('space export requires a SQLite store');
            if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 1000) throw new Error('export limit must be between 1 and 1000');
            const at = clock();
            const allowed = (node: HydroNode) => options.unrestricted === true || can_access_node(node, { now: at, permission_context: options.permission_context }).allowed;
            const node_page = options.node_done ? { items: [], has_more: false, next_cursor: null } : store.export_nodes_page(options.node_after ?? 0, options.limit);
            const provenance = node_page.items.flatMap(({ node }) =>
                allowed(node) ? [{ node_id: node.id, provenance: node.provenance, connector_provenance: node.metadata.connector_provenance ?? null }] : []);
            const next_node_after = node_page.has_more ? node_page.next_cursor : null;
            const audit_page = options.audit_done ? { items: [], has_more: false } : store.export_audit_page(options.audit_after ?? 0, options.limit);
            const audit_node_ids = new Set<string>();
            for (const entry of audit_page.items) for (const id of entry.affected_node_ids) audit_node_ids.add(id);
            const audit_nodes = new Map(store.load_nodes_by_ids([...audit_node_ids]).map((node) => [node.id, node]));
            const audit = audit_page.items.flatMap((entry) => {
                const readable = entry.affected_node_ids.every((id) => {
                    const node = audit_nodes.get(id);
                    return node !== undefined && allowed(node);
                });
                return readable ? [{ id: entry.audit_id, kind: entry.edge_type, at: entry.at, affected_node_ids: entry.affected_node_ids }] : [];
            });
            const next_audit_after = audit_page.has_more ? audit_page.items.at(-1)?.audit_id ?? null : null;
            return { provenance, audit, next_node_after, next_audit_after };
        },
        async setSpaceQuota(quota) {
            assert_importable();
            if (!store) throw new Error('space quotas require a SQLite store');
            for (const value of [quota.memories, quota.embeddings]) {
                if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error('space quota must be a non-negative integer or null');
            }
            store.set_space_quota(quota);
        },
        async getConnectorCursor(key) {
            ensure_open();
            if (!store) return structuredClone(connector_cursors.get(key) ?? null);
            return store.get_connector_cursor(key) ?? null;
        },
        async setConnectorCursor(key, cursor) {
            assert_importable();
            if (!store) { connector_cursors.set(key, structuredClone(cursor)); return; }
            store.set_connector_cursor(key, cursor);
        },
        async recallMultilingual(query) {
            ensure_open();
            const query_language = detect_language(query.text).language;
            const output_language = query.output_language ?? cfg.output_language ?? query_language ?? cfg.fallback_language;
            const result = await api.recall(query);
            return format_crosslingual_recall(result, query, {
                query_language,
                output_language,
                translation_provider: cfg.translation_provider,
                enable_translation: query.enable_translation ?? cfg.enable_translation,
            });
        },
        async applyImportPlan(plan) {
            assert_importable();
            if (!plan.connector_id || !plan.source_type || !plan.sync_item_id) throw new Error('connector plan identity is required');
            for (const node of plan.nodes_to_create) {
                if (!node.source_type || !node.external_id || !node.recorded_at || !node.provenance) {
                    throw new Error(`connector node ${node.key} is missing source identity, recorded_at, or provenance`);
                }
            }
            // The import transaction is synchronous, so embed before entering it, as ingest() does.
            const vectors = new Map<(typeof plan.nodes_to_create)[number], number[] | null>();
            for (const node of plan.nodes_to_create) vectors.set(node, node.vector !== undefined ? node.vector : await embed_import_content(node.content));
            const pending_traces = new Map<string, IngestResult>();
            const outcome = import_transaction().run(() => {
                const nodes_to_persist = new Map<string, HydroNode>();
                const edges_to_persist = new Map<string, HydroEdge>();
                const touched_world_ids = new Set<string>();
                const touched_entity_ids = new Set<string>();
                const touched_fact_refs = new Set<string>();
                const created_node_ids = new Set<string>();
                const created_edge_ids = new Set<string>();
                const created_world_ids = new Set<string>();
                const created_entity_ids = new Set<string>();
                const sketch_operations: MemorySketchOperation[] = [];
                const touch_world_path = (world_id: string) => {
                    for (const world of engine.worlds.get_world_path(world_id)) touched_world_ids.add(world.id);
                };
                const collect_ingest = (result: IngestResult) => {
                    for (const node of result.changed_nodes) nodes_to_persist.set(node.id, node);
                    for (const edge of result.edges) edges_to_persist.set(edge.id, edge);
                    for (const id of result.diff.created_node_ids) created_node_ids.add(id);
                    for (const id of result.diff.created_edge_ids) created_edge_ids.add(id);
                    for (const id of result.diff.world_ids) touch_world_path(id);
                    for (const entity of result.diff.resolved_entities) {
                        touched_entity_ids.add(entity.id);
                        if (entity.action === 'created' || entity.action === 'candidate') created_entity_ids.add(entity.id);
                    }
                    for (const ref of result.diff.worlddb_refs) touched_fact_refs.add(ref);
                    sketch_operations.push(...sketch_operations_for(result));
                };
                const existing_worlds = engine.worlds.world_list();
                const root = existing_worlds.find((world) => world.parent_world_id === null);
                if (!root) throw new Error('connector import requires a root world');
                const worlds_by_id = new Map(existing_worlds.map((world) => [world.id, world]));
                const worlds_by_connector = new Map<string, World>();
                for (const world of existing_worlds) {
                    const connector_id = world.metadata.connector_id;
                    const connector_key = world.metadata.connector_key;
                    if (typeof connector_id !== 'string' || typeof connector_key !== 'string') continue;
                    const map_key = connector_world_key(connector_id, connector_key);
                    if (!worlds_by_connector.has(map_key)) worlds_by_connector.set(map_key, world);
                }
                const world_ids = new Map<string, string>();
                const pending_worlds = [...plan.worlds_to_create];
                while (pending_worlds.length) {
                    const next = pending_worlds.findIndex((world) => world.parent_key === null || world_ids.has(world.parent_key));
                    if (next < 0) throw new Error('connector plan has an unresolved or cyclic world parent');
                    const world = pending_worlds.splice(next, 1)[0];
                    const map_key = connector_world_key(plan.connector_id, world.key);
                    const existing = worlds_by_connector.get(map_key);
                    const parent_id = world.parent_key
                        ? world_ids.get(world.parent_key) as string
                        : world.parent_world_id ?? root.id;
                    if (!worlds_by_id.has(parent_id)) throw new Error(`connector world ${world.key} references unknown parent ${parent_id}`);
                    const created = existing ?? engine.worlds.create_child_world(parent_id, {
                        name: world.name,
                        zone: world.zone,
                        contracts: world.contracts,
                        metadata: { ...world.metadata, connector_id: plan.connector_id, connector_key: world.key },
                        at: world.created_at,
                    });
                    world_ids.set(world.key, created.id);
                    if (!existing) {
                        created_world_ids.add(created.id);
                        worlds_by_connector.set(map_key, created);
                        worlds_by_id.set(created.id, created);
                        touch_world_path(created.id);
                    }
                }
                for (const mention of plan.entities_to_resolve) {
                    const resolved = engine.resolver.resolve(mention);
                    touched_entity_ids.add(resolved.entity.id);
                    if (resolved.action === 'created' || resolved.action === 'candidate') created_entity_ids.add(resolved.entity.id);
                }
                const node_ids = new Map<string, string>();
                for (const node of plan.nodes_to_create) {
                    const world_id = world_ids.get(node.world_key)
                        ?? worlds_by_connector.get(connector_world_key(plan.connector_id, node.world_key))?.id;
                    if (!world_id) throw new Error(`connector node ${node.key} references unknown world ${node.world_key}`);
                    const result = engine.ingest({
                        id: node.id,
                        user_id: cfg.user_id,
                        text: node.content,
                        vector: vectors.get(node),
                        at: node.recorded_at,
                        observed_at: node.observed_at,
                        valid_from: node.valid_from,
                        valid_to: node.valid_to,
                        world_id,
                        facet_hint: node.facet,
                        external: node.zone === 'exocortex',
                        source: node.zone === 'exocortex' ? node.grounding_source : undefined,
                        grounding_ref: node.zone === 'exocortex' ? `connector:${plan.connector_id}:${node.external_id}:${node.checksum}` : undefined,
                        entity_hints: node.entities,
                        contract: {
                            source_required: node.zone === 'exocortex',
                            expires_if_unconfirmed: node.zone === 'exocortex',
                            ...permission_contract(node.permission),
                            ...node.contract,
                        },
                        metadata: {
                            ...node.metadata,
                            connector_id: plan.connector_id,
                            source_type: node.source_type,
                            external_id: node.external_id,
                            title: node.title,
                            url: node.url,
                            version: node.version,
                            checksum: node.checksum,
                            timestamp_seconds: node.timestamp_seconds,
                            connector_provenance: node.provenance,
                        },
                        conflict_behavior: node.conflict_behavior ?? 'auto',
                    });
                    pending_traces.set(result.node.id, result);
                    collect_ingest(result);
                    node_ids.set(node.key, result.node.id);
                }
                const endpoint_ids = new Set<string>();
                for (const edge of plan.edges_to_create) {
                    endpoint_ids.add(node_ids.get(edge.from) ?? edge.from);
                    endpoint_ids.add(node_ids.get(edge.to) ?? edge.to);
                }
                for (const action of plan.deletion_or_supersession_actions) {
                    endpoint_ids.add(action.target_node_id);
                    if (action.replacement_node_key) endpoint_ids.add(node_ids.get(action.replacement_node_key) ?? action.replacement_node_key);
                }
                const edge_context = new EdgeContext({
                    now: plan.recorded_at,
                    nodes: [...endpoint_ids].flatMap((id) => engine.graph.get_node(id) ?? []),
                });
                const explicit_edges = plan.edges_to_create.map((edge) => import_edge(edge, node_ids, edge_context));
                const deletion_replacements = new Map<string, string>();
                for (const action of plan.deletion_or_supersession_actions) {
                    let replacement = action.replacement_node_key ? node_ids.get(action.replacement_node_key) : undefined;
                    if (!replacement && action.type === 'source_deleted') {
                        replacement = deletion_replacements.get(action.external_id);
                    }
                    if (!replacement && action.type === 'source_deleted') {
                        const target = engine.graph.get_node(action.target_node_id);
                        if (!target) throw new Error(`connector deletion target not found: ${action.target_node_id}`);
                        const tombstone = engine.ingest({
                            id: `connector-deleted:${plan.connector_id}:${action.external_id}:${action.recorded_at}`,
                            user_id: cfg.user_id,
                            text: `Source item deleted: ${action.external_id}`,
                            at: action.recorded_at,
                            observed_at: action.recorded_at,
                            valid_from: action.recorded_at,
                            world_id: target.world.world_id,
                            facet_hint: 'reflective',
                            external: true,
                            source: { id: plan.connector_id, kind: 'api', reliability: 0.8 },
                            contract: { use_for_reasoning: false, use_for_personalization: false, expires_if_unconfirmed: true },
                            metadata: { source_deleted: true, external_id: action.external_id, reason: action.reason },
                        });
                        replacement = tombstone.node.id;
                        deletion_replacements.set(action.external_id, replacement);
                        edge_context.add_node(tombstone.node);
                        collect_ingest(tombstone);
                    }
                    if (!replacement) throw new Error(`connector supersession replacement not found for ${action.external_id}`);
                    explicit_edges.push(import_edge({
                        key: `action:${action.type}:${action.external_id}`,
                        from: replacement,
                        to: action.target_node_id,
                        type: 'supersedes',
                        confidence: 1,
                        weight: 1,
                        valid_from: action.recorded_at,
                        valid_to: null,
                        observed_at: action.recorded_at,
                        recorded_at: action.recorded_at,
                        metadata: { action: action.type, reason: action.reason },
                    }, node_ids, edge_context));
                }
                for (const node of edge_context.changed_node_list()) {
                    engine.graph.apply_node_version(node);
                    engine.index.add(node);
                    nodes_to_persist.set(node.id, node);
                }
                for (const edge of explicit_edges) {
                    const existed_before = engine.graph.get_edge(edge.id) !== undefined;
                    engine.graph.add_edge(edge);
                    const from = engine.graph.get_node(edge.from);
                    if (from) {
                        engine.worlds.add_edge_to_world(from.world.world_id, edge.id, { at: plan.recorded_at });
                        touch_world_path(from.world.world_id);
                    }
                    if (!existed_before) {
                        edges_to_persist.set(edge.id, edge);
                        created_edge_ids.add(edge.id);
                    }
                }
                if (store) store.transaction(() => {
                    store.save_batch([...nodes_to_persist.values()], [...edges_to_persist.values()]);
                    if (nodes_to_persist.size) store.append_audit({
                        edge_type: 'import',
                        at: plan.recorded_at,
                        affected_node_ids: [...nodes_to_persist.keys()],
                        summary: 'import committed',
                        audit_json: {},
                    });
                    for (const world_id of touched_world_ids) {
                        const world = engine.worlds.get_world(world_id);
                        if (world) store.save_world(world, false);
                    }
                    for (const node_id of created_node_ids) {
                        const node = engine.graph.get_node(node_id);
                        if (node) store.add_world_node_ref(node.world.world_id, node.id);
                    }
                    for (const edge_id of created_edge_ids) {
                        const edge = engine.graph.get_edge(edge_id);
                        const source = edge ? engine.graph.get_node(edge.from) : undefined;
                        if (source) store.add_world_edge_ref(source.world.world_id, edge_id);
                    }
                    for (const entity_id of touched_entity_ids) {
                        const entity = engine.resolver.get_entity(entity_id);
                        if (entity) store.save_entity(entity);
                    }
                    for (const ref of touched_fact_refs) {
                        const fact = engine.worlddb.get(ref);
                        if (fact) store.save_grounded_fact(fact);
                    }
                    store.save_placements(engine.worlds.placement_history_list());
                    store.save_sketch_operations('global', sketch_operations, plan.recorded_at);
                    apply_retention();
                });
                return {
                    plan_id: plan.sync_item_id,
                    node_ids: [...created_node_ids],
                    edge_ids: [...created_edge_ids],
                    world_ids: [...created_world_ids],
                    entity_ids: [...created_entity_ids],
                };
            });
            for (const [id, trace] of pending_traces) traces.set(id, trace);
            return outcome;
        },
        async embedImportContent(content) {
            assert_importable();
            return embed_import_content(content);
        },
        async runDecay(params = {}) {
            ensure_open();
            if (config.readonly === true) throw new Error('decay maintenance is unavailable in readonly mode');
            const at = params.now ?? clock();
            if (!Number.isFinite(at)) throw new Error('decay time must be finite');
            const limit = params.limit ?? 256;
            if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new Error('decay limit must be an integer between 1 and 10000');
            const min_change = params.min_change ?? 1e-6;
            if (!Number.isFinite(min_change) || min_change < 0 || min_change > 1) throw new Error('min_change must be between 0 and 1');
            const decay_world_ids = params.world_id === undefined
                ? null
                : new Set(engine.worlds.query_world_subtree(params.world_id).world_ids);
            let batch: HydroNode[];
            let has_more: boolean;
            let next_cursor: string | null;
            if (store) {
                const page = store.load_nodes_by_id_keyset({
                    after_id: params.after_id,
                    limit,
                    world_ids: decay_world_ids === null ? null : [...decay_world_ids],
                });
                batch = page.nodes;
                has_more = page.has_more;
                next_cursor = page.has_more ? page.next_cursor : null;
            } else {
                const candidates = engine.graph.node_list()
                    .filter((node) => decay_world_ids === null || decay_world_ids.has(node.world.world_id))
                    .filter((node) => params.after_id === undefined || node.id.localeCompare(params.after_id) > 0)
                    .sort((left, right) => left.id.localeCompare(right.id));
                batch = candidates.slice(0, limit);
                has_more = candidates.length > limit;
                next_cursor = has_more ? batch.at(-1)?.id ?? null : null;
            }
            const tiers: Record<decay_tier, number> = { hot: 0, warm: 0, cold: 0 };
            const changed: HydroNode[] = [];
            for (const node of batch) {
                const version = decay_node(node, at, cfg.decay_policy);
                const projection = project_node_decay(version, at, cfg.decay_policy);
                tiers[projection.tier]++;
                if (Math.abs(version.state.activation - node.state.activation) >= min_change ||
                    Math.abs(version.state.decay_rate - node.state.decay_rate) >= min_change) changed.push(version);
            }
            commit_node_versions(changed, { kind: 'decay', at, details: { tiers, scanned: batch.length } });
            const complete = !has_more;
            return {
                at,
                scanned: batch.length,
                updated: changed.length,
                node_ids: changed.map((node) => node.id),
                next_cursor: complete ? null : next_cursor,
                complete,
                tiers,
            };
        },
        async reinforce(id, params = {}) {
            ensure_open();
            if (config.readonly === true) throw new Error('reinforcement is unavailable in readonly mode');
            const node = engine.graph.get_node(id);
            if (!node) throw new Error(`memory ${id} was not found`);
            const at = params.at ?? clock();
            const version = reinforce_node(node, at, params.amount, cfg.decay_policy);
            commit_node_versions([version], {
                kind: 'reinforce',
                at: version.state.last_reinforced_at ?? at,
                details: { amount: params.amount ?? cfg.decay_policy?.reinforcement_gain ?? 0.2 },
            });
            return engine.graph.get_node(id) as HydroNode;
        },
        async pruneAuditLog(options) {
            assert_writable('audit retention');
            validate_prune_options(options, 'audit_retention');
            const effective = options ?? audit_retention;
            if (!store || !effective) return { removed: 0 };
            return { removed: store.prune_audit_log(effective) };
        },
        async pruneColdLogs(options) {
            assert_writable('cold log retention');
            validate_prune_options(options, 'cold_log_retention');
            const effective = options ?? cold_log_retention;
            if (!store || !effective) return { removed: 0 };
            return { removed: store.prune_cold_logs(effective) };
        },
        async compactSketches(at) {
            assert_writable('sketch compaction');
            if (!store) return { pruned: 0, compacted: 0 };
            const compact_at = at ?? clock();
            if (!Number.isFinite(compact_at)) throw new Error('sketch compaction time must be finite');
            return store.compact_sketch_states(compact_at);
        },
        async purgeNodes(node_ids) {
            assert_writable('memory purge');
            if (!store) throw new Error('memory purge requires a SQLite store');
            if (!Array.isArray(node_ids)) throw new Error('purge node_ids must be an array');
            for (const id of node_ids) {
                if (typeof id !== 'string' || id.length === 0) throw new Error('purge node_ids must be non-empty strings');
            }
            const unique = [...new Set(node_ids)];
            const purge_set = new Set(unique);
            return store.transaction(() => {
                const result = store!.purge_nodes(unique);
                store!.append_audit({
                    edge_type: 'purge',
                    at: clock(),
                    affected_node_ids: unique,
                    summary: `purged ${result.nodes} nodes`,
                    audit_json: { ...result, requested_node_ids: unique },
                });
                const graph_snapshot = engine.graph.snapshot();
                const removed_edge_ids = new Set<string>();
                for (const edge of graph_snapshot.edges.values()) {
                    if (purge_set.has(edge.from) || purge_set.has(edge.to)) removed_edge_ids.add(edge.id);
                }
                for (const id of unique) graph_snapshot.nodes.delete(id);
                for (const id of removed_edge_ids) graph_snapshot.edges.delete(id);
                const world_snapshot = engine.worlds.snapshot();
                for (const world of world_snapshot.worlds.values()) {
                    world.node_refs = world.node_refs.filter((id) => !purge_set.has(id));
                    world.edge_refs = world.edge_refs.filter((id) => !removed_edge_ids.has(id));
                }
                for (const id of unique) world_snapshot.primary_world_of.delete(id);
                const placements_before = world_snapshot.placement_history.length;
                world_snapshot.placement_history = world_snapshot.placement_history.filter((placement) => !purge_set.has(placement.node_id));
                const placements = placements_before - world_snapshot.placement_history.length;
                engine.graph.restore(graph_snapshot);
                engine.worlds.restore(world_snapshot);
                engine.index.restore(engine.index.snapshot().filter((node) => !purge_set.has(node.id)));
                for (const id of unique) traces.delete(id);
                return { ...result, placements };
            });
        },
        async close() {
            if (closed) return;
            if (store && config.readonly !== true) {
                apply_retention();
                store.save_placements(engine.worlds.placement_history_list());
                store.save_sketch_state('global', engine.sketches);
            }
            store?.close();
            closed = true;
        },
        status: () => ({ name: 'longmemory-hydrograph', phase: 'phase-19-public-api', ready: !closed, store: cfg.store }),
        invariants: () => hydrograph_invariants,
    };
    return api;
}

export { create_memory as createMemory };
