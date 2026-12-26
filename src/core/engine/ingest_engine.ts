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
 *  file  : src/core/engine/ingest_engine.ts
 *  usage : implements the LongMemory ingest engine component
 */


import { EdgeContext } from '../edges/edge_context.js';
import { default_edge_registry, EdgeRegistry } from '../edges/edge_registry.js';
import { insert_edge } from '../edges/edge_runtime.js';
import { create_exocortex_fact, type GroundedFact } from '../grounding/exocortex.js';
import { InMemoryWorldDB, type WorldDBAdapter } from '../grounding/worlddb_adapter.js';
import { resolve_multilingual_entity } from '../i18n/multilingual_entity_resolver.js';
import { MemorySketches, type MemorySketchOperation } from '../math/sketches.js';
import { consolidate_memories } from '../memory/consolidation.js';
import { create_hydro_edge, create_hydro_node, DurableGraph } from '../memory/durable_graph.js';
import { consolidation_group_key, MAX_CONSOLIDATION_GROUP_SIZE } from '../memory/pattern_detector.js';
import { WorkingMemory } from '../memory/working_memory.js';
import { InMemoryRecallIndex } from '../recall/candidate_selection.js';
import { EntityResolver, type ResolveResult } from '../resolver/entity_resolver.js';
import { default_contract, type AccessScope, type Contract, type PrivacyLevel, type SourcePermission } from '../types/contract.js';
import type { HydroEdge } from '../types/hydro_edge.js';
import type { HydroNode, HydroNodeInput } from '../types/hydro_node.js';
import { default_node_state } from '../types/node_state.js';
import { manual_provenance } from '../types/provenance.js';
import type { World } from '../types/world.js';
import { WorldGraph } from '../worlds/recursive_world.js';
import { claims_conflict, claims_match, extract_claims, summarize_claims, type ExtractedClaim } from './claim_extractor.js';
import { extract_facets } from './facet_extractor.js';
import { IngestTransaction } from './ingest_transaction.js';
import { parse_perception, type MemoryEvent, type ParsedPerception } from './perception_parser.js';

export type IngestTraceStep = {
    step: number;
    name: string;
    detail: string;
};

export type MemoryDiff = {
    created_node_ids: string[];
    updated_node_ids: string[];
    created_edge_ids: string[];
    resolved_entities: Array<{ mention: string; id: string; action: ResolveResult['action'] }>;
    world_ids: string[];
    worlddb_refs: string[];
    index_updates: string[];
    sketch_updates: string[];
    consolidated_node_ids: string[];
};

export type IngestResult = {
    node: HydroNode;

    changed_nodes: HydroNode[];
    nodes: HydroNode[];
    edges: HydroEdge[];
    diff: MemoryDiff;
    trace: IngestTraceStep[];
};

export type IngestEngineOptions = {
    now?: () => number;
    graph?: DurableGraph;
    resolver?: EntityResolver;
    worlds?: WorldGraph;
    worlddb?: WorldDBAdapter;
    index?: InMemoryRecallIndex;
    sketches?: MemorySketches;
    working?: WorkingMemory;
    edge_registry?: EdgeRegistry;
    auto_consolidate?: boolean;
    working_memory_capacity?: number;
    vector_dimension?: number;
};

// Symbol.for keeps the operations visible even when core and store modules are loaded
// through different module systems (ESM import vs. createRequire).
const sketch_operations_symbol = Symbol.for('longmemory.ingest.sketch_operations');

export function sketch_operations_for(result: IngestResult): readonly MemorySketchOperation[] {
    return (Reflect.get(result, sketch_operations_symbol) as readonly MemorySketchOperation[] | undefined) ?? [];
}

const boolean_contract_fields = [
    'use_for_reasoning',
    'use_for_personalization',
    'use_for_prediction',
    'use_for_emotional_context',
    'use_for_associative_recall',
    'requires_grounding',
    'expires_if_unconfirmed',
    'source_required',
    'preserve_exact_language',
    'translation_allowed',
    'transliteration_allowed',
] as const;
const privacy_levels = new Set<string>(['public', 'private', 'sensitive', 'secret']);
const access_scopes = new Set<string>(['public', 'private', 'project', 'team', 'user_only', 'source_restricted']);

function invalid_contract(detail: string): Error {
    return new Error(`invalid contract: ${detail}`);
}

export function normalize_source_permission(value: unknown, field = 'source_permission'): SourcePermission | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object' || Array.isArray(value)) throw invalid_contract(`${field} must be an object or null`);
    const raw = value as Record<string, unknown>;
    if (typeof raw.scope !== 'string' || !access_scopes.has(raw.scope)) {
        throw invalid_contract(`${field}.scope must be a valid access scope`);
    }
    const strings = (key: 'user_ids' | 'team_ids' | 'project_ids'): string[] => {
        const candidate = raw[key];
        // Missing arrays are normalized fail-closed (empty = nobody matches) instead of
        // poisoning gates with TypeError; wrong types are rejected before persistence.
        if (candidate === undefined) return [];
        if (!Array.isArray(candidate) || !candidate.every((item) => typeof item === 'string')) {
            throw invalid_contract(`${field}.${key} must be an array of strings`);
        }
        return [...candidate];
    };
    const source_id = raw.source_id;
    if (source_id !== undefined && source_id !== null && typeof source_id !== 'string') {
        throw invalid_contract(`${field}.source_id must be a string or null`);
    }
    return {
        scope: raw.scope as AccessScope,
        user_ids: strings('user_ids'),
        team_ids: strings('team_ids'),
        project_ids: strings('project_ids'),
        source_id: typeof source_id === 'string' ? source_id : null,
    };
}

export function normalize_contract_override(input: unknown): Partial<Contract> {
    if (input === undefined) return {};
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw invalid_contract('override must be an object');
    }
    const raw = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const field of boolean_contract_fields) {
        if (raw[field] === undefined) continue;
        if (typeof raw[field] !== 'boolean') throw invalid_contract(`${field} must be a boolean`);
        out[field] = raw[field];
    }
    if (raw.privacy_level !== undefined) {
        if (typeof raw.privacy_level !== 'string' || !privacy_levels.has(raw.privacy_level)) {
            throw invalid_contract('privacy_level must be public, private, sensitive, or secret');
        }
        out.privacy_level = raw.privacy_level as PrivacyLevel;
    }
    if (raw.max_valid_duration !== undefined) {
        const duration = raw.max_valid_duration;
        if (duration !== null && (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0)) {
            throw invalid_contract('max_valid_duration must be a non-negative finite number or null');
        }
        out.max_valid_duration = duration;
    }
    if (raw.source_permission !== undefined) {
        out.source_permission = normalize_source_permission(raw.source_permission);
    }
    return out as Partial<Contract>;
}

function relation_edge(type: string, from: string, to: string, at: number): HydroEdge {
    return create_hydro_edge({
        from, to, type, confidence: 0.9, weight: 1,
        temporal: { valid_from: at, valid_to: null, observed_at: at, recorded_at: at },
        handler: { handler: type, params: {} },
        provenance: manual_provenance('ingest', at),
    });
}

function node_claims(node: HydroNode): readonly ExtractedClaim[] {
    return node.content.claims ?? extract_claims(node.content.raw);
}

const is_current = (node: HydroNode): boolean => node.state.status === 'active' && node.temporal.superseded_at === null;

// an index keeps one node per key: a current node before a superseded one, then the latest.
function replaces(node: HydroNode, prior: HydroNode | undefined): boolean {
    if (!prior) return true;
    if (is_current(node) !== is_current(prior)) return is_current(node);
    return prior.temporal.valid_from < node.temporal.valid_from
        || (prior.temporal.valid_from === node.temporal.valid_from && prior.temporal.observed_at <= node.temporal.observed_at);
}

// unlike claims[0], resolves the specific claim a topic key was registered from,
// so a turn with several clauses reconciles each one against its own history.
function claim_by_topic(node: HydroNode, topic: string): ExtractedClaim | undefined {
    return node_claims(node).find((claim) => claim.topic === topic);
}

function relationship_key(world_id: string, user_id: unknown, value: string): string {
    return JSON.stringify([world_id, user_id, value]);
}

export class IngestEngine {
    readonly graph: DurableGraph;
    readonly resolver: EntityResolver;
    readonly worlds: WorldGraph;
    readonly worlddb: WorldDBAdapter;
    readonly index: InMemoryRecallIndex;
    readonly sketches: MemorySketches;
    readonly working: WorkingMemory;
    readonly edge_registry: EdgeRegistry;
    readonly auto_consolidate: boolean;
    private readonly now: () => number;
    private readonly root_world_id: string;
    private readonly current_claim_nodes = new Map<string, string>();
    private readonly grounding_nodes = new Map<string, string>();
    private readonly conversation_nodes = new Map<string, HydroNode[]>();
    private readonly conversation_members = new Set<string>();
    private readonly consolidation_groups = new Map<string, HydroNode[]>();
    private readonly consolidation_group_keys = new Map<string, string>();
    private consolidation_groups_revision = -1;
    private relationship_graph_revision = -1;

    constructor(options: IngestEngineOptions = {}) {
        this.now = options.now ?? (() => Date.now());
        const at = this.now();
        this.graph = options.graph ?? new DurableGraph();
        this.resolver = options.resolver ?? new EntityResolver({ now: () => this.now() });
        this.worlds = options.worlds ?? new WorldGraph({ now: () => this.now(), dim: options.vector_dimension ?? 8 });
        this.worlddb = options.worlddb ?? new InMemoryWorldDB(this.now);
        this.index = options.index ?? new InMemoryRecallIndex([]);
        this.sketches = options.sketches ?? new MemorySketches({ vector_dimension: options.vector_dimension ?? 8 });
        this.working = options.working ?? new WorkingMemory(options.working_memory_capacity ?? 128);
        this.edge_registry = options.edge_registry ?? default_edge_registry();
        this.auto_consolidate = options.auto_consolidate ?? false;
        const existing_root = this.worlds.world_list().find((world) => world.parent_world_id === null);
        this.root_world_id = existing_root?.id ?? this.worlds.create_world({ name: 'Memory', zone: 'mixed', at }).id;
    }

    ingest(event: MemoryEvent): IngestResult {
        const transaction = new IngestTransaction({
            graph: this.graph,
            resolver: this.resolver,
            worlds: this.worlds,
            worlddb: this.worlddb,
            index: this.index,
            sketches: this.sketches,
            working: this.working,
        });
        return transaction.run(() => this.ingest_atomic(event));
    }

    private ingest_atomic(event: MemoryEvent): IngestResult {
        const trace: IngestTraceStep[] = [];
        const at = event.at ?? this.now();

        trace.push({ step: 1, name: 'accept', detail: `accepted raw event ${event.id ?? '(content-addressed)'}` });

        const parsed = parse_perception(event, at);
        trace.push({ step: 2, name: 'parse', detail: `${parsed.entities.length} entities, ${parsed.claims.length} claims, zone ${parsed.zone}` });

        const facets = extract_facets(parsed);
        trace.push({ step: 3, name: 'facets', detail: Object.entries(facets).filter(([, value]) => value !== null).map(([name]) => name).join(', ') });

        const world = this.select_world(parsed);
        trace.push({ step: 4, name: 'world', detail: `${world.name} (${world.id})` });

        const fact = parsed.zone === 'exocortex' ? this.create_fact(parsed) : null;
        const grounding = this.find_grounding(parsed, fact);
        const contract = this.contract_for(parsed, world, grounding !== null);

        // Node identity/content hash excludes metadata, so the duplicate check can run before
        // working memory and entity resolution mutate anything.
        const identity_draft = this.create_node(parsed, facets, world, contract, fact, grounding, []);
        const existing = this.graph.get_node(identity_draft.id);
        if (existing) {
            if (existing.content_hash !== identity_draft.content_hash || existing.world.world_id !== identity_draft.world.world_id
                || (existing.metadata.user_id ?? existing.provenance.created_by) !== parsed.event.user_id) {
                throw new Error(`ingest: refusing identity or scope change for ${identity_draft.id}`);
            }
            trace.push({ step: 5, name: 'memory_diff', detail: 'existing durable event reused; lifecycle preserved' });
            return {
                node: existing, changed_nodes: [], nodes: [], edges: [], trace,
                diff: {
                    created_node_ids: [], updated_node_ids: [], created_edge_ids: [],
                    resolved_entities: [], world_ids: [existing.world.world_id], worlddb_refs: [],
                    index_updates: [], sketch_updates: [], consolidated_node_ids: [],
                },
            };
        }

        const working_entry = this.working.push(event, at);
        trace.push({ step: 5, name: 'working_memory', detail: `buffered sequence ${working_entry.sequence}` });

        // Rule 1: resolution happens before node creation or durable graph write.
        const resolved = parsed.entities.map((mention) => ({ mention, result: resolve_multilingual_entity(this.resolver, mention) }));
        trace.push({ step: 6, name: 'entity_resolution', detail: resolved.map((item) => `${item.mention.name}->${item.result.entity.id}`).join(', ') || 'no entities' });

        const draft = this.create_node(parsed, facets, world, contract, fact, grounding,
            resolved.map(({ mention, result }) => ({ id: result.entity.id, name: result.entity.canonical_name, mention: mention.name })));
        trace.push({ step: 7, name: 'node_staged', detail: `${draft.id} created after entity resolution` });

        if (fact) this.worlddb.upsert?.(fact);
        const staged_edges = this.relationships_for(draft, parsed, grounding);
        if (this.auto_consolidate) this.ensure_consolidation_groups();
        const context_nodes = this.auto_consolidate
            ? this.consolidation_context_nodes(draft, staged_edges)
            : [...new Set(staged_edges.flatMap((edge) => [edge.from, edge.to]))]
                .flatMap((id) => this.graph.get_node(id) ?? []);
        const context = new EdgeContext({ now: at, nodes: context_nodes });
        context.add_node(draft);
        for (const edge of staged_edges) insert_edge(edge, context, this.edge_registry);
        trace.push({ step: 8, name: 'edges_executed', detail: staged_edges.map((edge) => edge.type).join(', ') || 'none' });
        trace.push({ step: 9, name: 'bitemporal_mvcc', detail: `valid ${parsed.valid_from}..${parsed.valid_to ?? 'open'}, recorded ${parsed.at}` });
        trace.push({ step: 10, name: 'grounding', detail: grounding ? `attached ${grounding.ref}` : 'no external grounding attached' });
        trace.push({ step: 11, name: 'contract', detail: `reasoning=${contract.use_for_reasoning}, requires_grounding=${contract.requires_grounding}` });

        const sketch_operations = this.sketch_operations(parsed, world, resolved, staged_edges);
        trace.push({ step: 12, name: 'indexes_and_sketches', detail: `indexed ${draft.id}; updated ${resolved.length} entity frequencies` });

        const consolidated_ids: string[] = [];
        if (this.auto_consolidate) {
            const consolidated = consolidate_memories(context.node_list(), {
                now: at,
                contradictions: context.unresolved_contradictions(),
                worlddb: this.worlddb,
                node_exists: (id) => this.graph.has_node(id),
                edge_exists: (id) => this.graph.get_edge(id) !== undefined,
            });
            for (const node of consolidated.memories) {
                context.add_node(node);
                consolidated_ids.push(node.id);
            }
            for (const edge of consolidated.edges) {
                insert_edge(edge, context, this.edge_registry);
                staged_edges.push(edge);
            }
        }
        trace.push({ step: 13, name: 'consolidation', detail: this.auto_consolidate ? `${consolidated_ids.length} derived nodes` : 'disabled' });

        const changed_nodes = context.changed_node_list();
        const created = changed_nodes.filter((node) => !this.graph.has_node(node.id)).map((node) => node.id);
        const updated = changed_nodes.filter((node) => this.graph.has_node(node.id)).map((node) => node.id);
        const created_edges = staged_edges.filter((edge) => !this.graph.get_edge(edge.id));

        // Commit only after every edge handler and optional consolidation succeeds.
        for (const node of changed_nodes) this.graph.apply_node_version(node);
        for (const edge of staged_edges) this.graph.add_edge(edge);
        for (const node of changed_nodes) this.index.add(node);
        for (const node of changed_nodes) this.worlds.add_node_to_world(node.world.world_id, node.id, { at });
        for (const edge of staged_edges) {
            const source_world_id = this.graph.get_node(edge.from)?.world.world_id ?? world.id;
            this.worlds.add_edge_to_world(source_world_id, edge.id, { at });
        }
        this.apply_sketch_operations(sketch_operations);
        for (const node of changed_nodes) this.register_relationship_node(node);
        this.relationship_graph_revision = this.graph.revision;
        if (this.auto_consolidate) this.update_consolidation_groups(changed_nodes);

        const affected_world_ids = [...new Set([
            world.id,
            ...changed_nodes.map((node) => node.world.world_id),
            ...staged_edges.map((edge) => this.graph.get_node(edge.from)?.world.world_id).filter((id): id is string => id !== undefined),
        ])];

        const committed = this.graph.get_node(draft.id) as HydroNode;
        const diff: MemoryDiff = {
            created_node_ids: created,
            updated_node_ids: updated,
            created_edge_ids: created_edges.map((edge) => edge.id),
            resolved_entities: resolved.map((item) => ({ mention: item.mention.name, id: item.result.entity.id, action: item.result.action })),
            world_ids: affected_world_ids,
            worlddb_refs: fact ? [fact.ref] : grounding ? [grounding.ref] : [],
            index_updates: [...new Set([...created, ...updated])],
            sketch_updates: [
                ...resolved.map((item) => `entities:${item.result.entity.id}`),
                ...(parsed.event.tags ?? []).map((tag) => `tags:${tag}`),
                ...staged_edges.map((edge) => `relations:${edge.type}`),
                ...affected_world_ids.map((id) => `worlds:${id}`),
                ...parsed.claims.map((claim) => `patterns:${claim.topic}`),
            ],
            consolidated_node_ids: consolidated_ids,
        };
        trace.push({ step: 14, name: 'memory_diff', detail: `${created.length} created, ${updated.length} updated, ${created_edges.length} edges` });
        const created_set = new Set(created);
        const result: IngestResult = {
            node: committed,
            changed_nodes,
            nodes: changed_nodes.filter((node) => created_set.has(node.id)),
            edges: created_edges,
            diff,
            trace,
        };
        Object.defineProperty(result, sketch_operations_symbol, {
            value: sketch_operations,
            enumerable: false,
        });
        return result;
    }

    private select_world(parsed: ParsedPerception): World {
        if (parsed.event.world_id) {
            const selected = this.worlds.get_world(parsed.event.world_id);
            if (!selected) throw new Error(`unknown world: ${parsed.event.world_id}`);
            return selected;
        }
        const name = parsed.event.world ?? `${parsed.event.user_id}:${parsed.zone}`;
        const existing = this.worlds.get_world_by_name(name);
        return existing ?? this.worlds.create_child_world(this.root_world_id, {
            name,
            zone: parsed.zone,
            at: parsed.at,
        }, { defer_hash: true });
    }

    private create_fact(parsed: ParsedPerception): GroundedFact {
        const source = parsed.event.source ?? { id: 'manual-external', kind: 'manual' as const, reliability: 0.7 };
        return create_exocortex_fact({
            ref: parsed.event.grounding_ref,
            statement: parsed.text,
            source,
            vector: parsed.event.vector ?? null,
            observed_at: parsed.observed_at,
            valid_from: parsed.valid_from,
            valid_to: parsed.valid_to,
            metadata: { ...parsed.event.metadata, user_id: parsed.event.user_id },
        });
    }

    private find_grounding(parsed: ParsedPerception, fact: GroundedFact | null): GroundedFact | null {
        if (fact) return fact;
        if (parsed.event.grounding_ref) return this.worlddb.get(parsed.event.grounding_ref);
        if (parsed.claims.length === 0) return null;
        // Search ranks by shared words, so a hit is evidence only when it states every claim of the memory.
        // Checking the claims' words first avoids extracting claims from every hit.
        const words = parsed.claims.flatMap((claim) => claim.object.split(/\s+/));
        this.ensure_relationship_indexes();
        return this.worlddb.search(parsed.text).find((hit) => {
            const text = hit.statement.toLowerCase();
            if (!words.every((word) => text.includes(word))) return false;
            const stated = this.fact_claims(hit);
            return parsed.claims.every((claim) => stated.some((other) => claims_match(claim, other)));
        }) ?? null;
    }

    // The fact's node knows who spoke, which the statement alone does not. Adapter facts can lack a node or outdate it.
    private fact_claims(fact: GroundedFact): readonly ExtractedClaim[] {
        const node = this.graph.get_node(this.grounding_nodes.get(fact.ref) ?? '');
        return node?.content.raw.trim() === fact.statement ? node_claims(node) : extract_claims(fact.statement);
    }

    private contract_for(parsed: ParsedPerception, world: World, grounded: boolean): Contract {
        const inherited = this.worlds.resolve_contracts(world.id);
        const factual = parsed.claims.some((claim) => claim.kind === 'fact');
        const merged: Contract = {
            ...default_contract(),
            ...inherited,
            requires_grounding: parsed.zone === 'endocortex' && factual ? true : inherited.requires_grounding,
            source_required: parsed.zone === 'exocortex' || grounded || inherited.source_required,
            ...normalize_contract_override(parsed.event.contract),
        };
        return {
            ...merged,
            source_permission: normalize_source_permission(merged.source_permission, 'contract.source_permission'),
        };
    }

    private create_node(
        parsed: ParsedPerception,
        facets: HydroNodeInput['facets'],
        world: World,
        contract: Contract,
        fact: GroundedFact | null,
        grounding: GroundedFact | null,
        resolved_entities: readonly { id: string; name: string; mention: string }[],
    ): HydroNode {
        const input: HydroNodeInput = {
            id: parsed.event.id ?? fact?.ref,
            content: {
                raw: parsed.multilingual.original_text,
                canonical: parsed.multilingual.normalization.canonical_text,
                summary: summarize_claims(parsed.claims, parsed.claims.length, {
                    speaker: parsed.event.speaker,
                    observed_at: parsed.observed_at,
                }) || parsed.multilingual.normalization.canonical_text,
                claims: parsed.claims,
                language: parsed.multilingual.language,
                script: parsed.multilingual.script.script,
                direction: parsed.multilingual.script.direction,
                original_text: parsed.multilingual.original_text,
                canonical_text: parsed.multilingual.normalization.canonical_text,
                translated_text: parsed.multilingual.translated_text,
                transliteration: parsed.multilingual.transliteration,
                locale: parsed.multilingual.locale,
                code_switch_segments: parsed.multilingual.code_switch_segments,
                language_confidence: parsed.multilingual.language_confidence,
                translation_provenance: parsed.multilingual.translation_provenance,
            },
            facets,
            world: {
                world_id: world.id,
                parent_world_id: world.parent_world_id,
                zone: parsed.zone,
                scope_path: world.scope_path,
            },
            temporal: {
                valid_from: parsed.valid_from,
                valid_to: parsed.valid_to,
                observed_at: parsed.observed_at,
                recorded_at: parsed.at,
                superseded_at: null,
            },
            contract,
            grounding: {
                worlddb_ref: grounding?.ref ?? null,
                source_ids: grounding ? [grounding.source.id] : [],
                grounding_score: grounding?.source.reliability ?? 0,
            },
            state: default_node_state(),
            vectors: { semantic: parsed.event.vector ?? null, type_vector: null, world_vector: world.world_vector },
            provenance: {
                ...manual_provenance(parsed.event.source?.id ?? parsed.event.user_id, parsed.observed_at),
                source_trace: [{ source_id: parsed.event.source?.id ?? parsed.event.user_id, ref: parsed.event.source_ref ?? null, at: parsed.observed_at }],
            },
            metadata: {
                ...(parsed.event.metadata ?? {}),
                user_id: parsed.event.user_id,
                ...(parsed.event.conversation_id ? { conversation_id: parsed.event.conversation_id } : {}),
                resolved_entities,
                ...(parsed.event.speaker ? { speaker: parsed.event.speaker } : {}),
            },
        };
        return create_hydro_node(input);
    }

    private relationships_for(
        draft: HydroNode,
        parsed: ParsedPerception,
        grounding: GroundedFact | null,
    ): HydroEdge[] {
        this.ensure_relationship_indexes();
        const edges: HydroEdge[] = [];
        const behavior = parsed.event.conflict_behavior ?? 'auto';
        if (behavior !== 'none') {
            // check every claim extracted from the turn, not just the first one, so a
            // clause after the opening sentence still reconciles against prior history.
            const conflicted_targets = new Set<string>();
            for (const incoming of parsed.claims) {
                const related_id = this.current_claim_nodes.get(relationship_key(draft.world.world_id, parsed.event.user_id, incoming.topic));
                if (!related_id || conflicted_targets.has(related_id)) continue;
                const related_node = this.graph.get_node(related_id);
                const related_claim = related_node ? claim_by_topic(related_node, incoming.topic) : undefined;
                if (related_node && related_claim && related_node.state.status === 'active' && related_node.temporal.superseded_at === null
                    && (behavior !== 'auto' || parsed.valid_from >= related_node.temporal.valid_from)
                    && claims_conflict(incoming, related_claim)) {
                    const type = behavior === 'supersede' ? 'supersedes'
                        : behavior === 'contradict' ? 'contradicts'
                            : incoming.kind === 'preference' || parsed.zone === 'exocortex' ? 'supersedes' : 'contradicts';
                    edges.push(relation_edge(type, draft.id, related_node.id, parsed.at));
                    conflicted_targets.add(related_id);
                }
            }
        }
        if (parsed.zone === 'endocortex' && grounding) {
            const target_id = this.grounding_nodes.get(grounding.ref);
            const target = target_id ? this.graph.get_node(target_id) : undefined;
            if (target) edges.push(relation_edge('grounds', draft.id, target.id, parsed.at));
        }
        const conversation_id = parsed.event.conversation_id;
        if (conversation_id) {
            const previous = this.previous_conversation_node(relationship_key(draft.world.world_id, parsed.event.user_id, conversation_id), parsed.observed_at, draft.id);
            if (previous) edges.push(relation_edge('refers_to', draft.id, previous.id, parsed.at));
        }
        return edges;
    }

    private register_relationship_node(node: HydroNode): void {
        // register every claim the node carries as the "current" pointer for its topic,
        // not just the first one, so later clauses remain reachable for future reconciliation.
        if (node.metadata.project_event_kind !== 'session_turn' && is_current(node)) {
            for (const claim of node_claims(node)) {
                const key = relationship_key(node.world.world_id, node.metadata.user_id ?? node.provenance.created_by, claim.topic);
                const prior_id = this.current_claim_nodes.get(key);
                const prior = prior_id ? this.graph.get_node(prior_id) : undefined;
                if (replaces(node, prior)) this.current_claim_nodes.set(key, node.id);
            }
        }
        const fact_ref = node.world.zone === 'exocortex' ? node.grounding.worlddb_ref : null;
        if (fact_ref && replaces(node, this.graph.get_node(this.grounding_nodes.get(fact_ref) ?? ''))) this.grounding_nodes.set(fact_ref, node.id);
        const conversation_id = typeof node.metadata.conversation_id === 'string' ? node.metadata.conversation_id : '';
        if (!conversation_id) return;
        const key = relationship_key(node.world.world_id, node.metadata.user_id ?? node.provenance.created_by, conversation_id);
        const values = this.conversation_nodes.get(key) ?? [];
        if (this.conversation_members.has(node.id)) {
            const existing = values.at(-1)?.id === node.id ? values.length - 1 : values.findIndex((item) => item.id === node.id);
            if (existing >= 0) values.splice(existing, 1);
        }
        this.conversation_members.add(node.id);
        if (!values.length || values[values.length - 1].temporal.observed_at <= node.temporal.observed_at) {
            values.push(node);
            this.conversation_nodes.set(key, values);
            return;
        }
        let low = 0;
        let high = values.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (values[middle].temporal.observed_at <= node.temporal.observed_at) low = middle + 1;
            else high = middle;
        }
        values.splice(low, 0, node);
        this.conversation_nodes.set(key, values);
    }

    private previous_conversation_node(conversation_id: string, observed_at: number, exclude_id: string): HydroNode | undefined {
        const values = this.conversation_nodes.get(conversation_id) ?? [];
        let low = 0;
        let high = values.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (values[middle].temporal.observed_at <= observed_at) low = middle + 1;
            else high = middle;
        }
        if (low > 0 && values[low - 1].id === exclude_id) low--;
        return low > 0 ? values[low - 1] : undefined;
    }

    private ensure_relationship_indexes(): void {
        if (this.relationship_graph_revision !== this.graph.revision) this.rebuild_relationship_indexes();
    }

    private rebuild_relationship_indexes(): void {
        this.current_claim_nodes.clear();
        this.grounding_nodes.clear();
        this.conversation_nodes.clear();
        this.conversation_members.clear();
        for (const node of this.graph.node_list().sort((left, right) => left.temporal.observed_at - right.temporal.observed_at)) {
            this.register_relationship_node(node);
        }
        this.relationship_graph_revision = this.graph.revision;
    }

    private ensure_consolidation_groups(): void {
        if (this.consolidation_groups_revision === this.graph.revision) return;
        this.consolidation_groups.clear();
        this.consolidation_group_keys.clear();
        const nodes = this.graph.node_list().sort((left, right) => left.id.localeCompare(right.id));
        for (const node of nodes) {
            const key = consolidation_group_key(node);
            if (key === null) continue;
            const group = this.consolidation_groups.get(key) ?? [];
            this.insert_consolidation_member(group, node);
            this.consolidation_groups.set(key, group);
            this.consolidation_group_keys.set(node.id, key);
        }
        this.consolidation_groups_revision = this.graph.revision;
    }

    private consolidation_context_nodes(draft: HydroNode, staged_edges: readonly HydroEdge[]): HydroNode[] {
        const nodes = new Map<string, HydroNode>();
        const add = (node: HydroNode | null | undefined): void => {
            if (node && !nodes.has(node.id)) nodes.set(node.id, node);
        };
        add(draft);
        for (const edge of staged_edges) {
            add(this.graph.get_node(edge.from));
            add(this.graph.get_node(edge.to));
        }
        const group_key = consolidation_group_key(draft);
        if (group_key !== null) {
            for (const node of this.consolidation_groups.get(group_key) ?? []) add(node);
        }
        return [...nodes.values()];
    }

    private update_consolidation_groups(changed_nodes: readonly HydroNode[]): void {
        for (const node of changed_nodes) {
            const previous_key = this.consolidation_group_keys.get(node.id);
            if (previous_key !== undefined) {
                const previous_group = this.consolidation_groups.get(previous_key);
                if (previous_group) {
                    const index = previous_group.findIndex((item) => item.id === node.id);
                    if (index >= 0) previous_group.splice(index, 1);
                    if (previous_group.length === 0) this.consolidation_groups.delete(previous_key);
                }
                this.consolidation_group_keys.delete(node.id);
            }
            const next_key = consolidation_group_key(node);
            if (next_key === null) continue;
            const group = this.consolidation_groups.get(next_key) ?? [];
            this.insert_consolidation_member(group, node);
            this.consolidation_groups.set(next_key, group);
            this.consolidation_group_keys.set(node.id, next_key);
        }
        this.consolidation_groups_revision = this.graph.revision;
    }

    private insert_consolidation_member(group: HydroNode[], node: HydroNode): void {
        const existing = group.findIndex((item) => item.id === node.id);
        if (existing >= 0) {
            group[existing] = node;
        } else {
            let low = 0;
            let high = group.length;
            while (low < high) {
                const middle = (low + high) >>> 1;
                if (group[middle].id.localeCompare(node.id) < 0) low = middle + 1;
                else high = middle;
            }
            group.splice(low, 0, node);
        }
        if (group.length > MAX_CONSOLIDATION_GROUP_SIZE) group.length = MAX_CONSOLIDATION_GROUP_SIZE;
    }

    private sketch_operations(
        parsed: ParsedPerception,
        world: World,
        resolved: Array<{ mention: ParsedPerception['entities'][number]; result: ResolveResult }>,
        edges: readonly HydroEdge[],
    ): MemorySketchOperation[] {
        const operations: MemorySketchOperation[] = [
            ...resolved.map((item): MemorySketchOperation => ({ type: 'frequency', domain: 'entities', key: item.result.entity.id })),
            ...(parsed.event.tags ?? []).map((tag): MemorySketchOperation => ({ type: 'frequency', domain: 'tags', key: tag })),
            ...edges.map((edge): MemorySketchOperation => ({ type: 'frequency', domain: 'relations', key: edge.type })),
            ...parsed.claims.map((claim): MemorySketchOperation => ({ type: 'frequency', domain: 'patterns', key: claim.topic })),
            { type: 'frequency', domain: 'worlds', key: world.id },
        ];
        const vector = parsed.event.vector;
        if (vector && vector.length === this.sketches.options.vector_dimension) {
            if (!vector.every(Number.isFinite)) throw new Error('event vector must contain finite values');
            operations.push({ type: 'world', id: world.id, vector });
            operations.push(...resolved.map((item): MemorySketchOperation => ({ type: 'drift', id: item.result.entity.id, vector })));
        }
        return operations;
    }

    private apply_sketch_operations(operations: readonly MemorySketchOperation[]): void {
        for (const operation of operations) this.sketches.apply_operation(operation);
    }
}
