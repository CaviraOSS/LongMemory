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
 *  file  : src/core/project/project_ingest.ts
 *  usage : implements the LongMemory project ingest component
 */


import { hash_canonical } from '../hash/content_hash.js';
import type { long_memory } from '../create_memory.js';
import { sync_connector, type connector_sync_options, type connector_sync_report } from '../connectors/connector_ingest.js';
import type { HydrographImportPlan, planned_node } from '../connectors/source_event.js';
import type { HydroNode } from '../types/hydro_node.js';
import { project_contract_to_memory, project_permission, type ProjectWorld, type project_world_kind } from './project_world.js';
import type { project_event, project_source_link, project_state } from './project_state.js';

const event_world: Record<project_event['kind'], project_world_kind> = {
    architecture: 'architecture', decision: 'decisions', requirement: 'constraints', goal: 'goals', constraint: 'constraints',
    task: 'tasks', bug: 'failures', failure: 'failures', preference: 'conventions', convention: 'conventions',
    deployment: 'deployments', risk: 'risks', question: 'questions', reference: 'references', agent_state: 'agent_sessions',
    code_fact: 'repositories', manual_fact: 'documents',
    skill: 'skills',
    session_turn: 'agent_sessions',
    session_summary: 'agent_sessions',
    asset: 'assets',
};

const replace_by_default = new Set<project_event['kind']>(['architecture', 'decision', 'requirement', 'goal', 'constraint', 'task', 'preference', 'convention', 'deployment', 'agent_state', 'code_fact', 'skill', 'asset']);

const event_plan = (project: ProjectWorld, state: project_state, event: project_event, at: number, vector?: number[] | null): { plan: HydrographImportPlan; event_id: string; node_id: string } => {
    const topic = event.topic ?? event.kind;
    const event_id = event.id ?? `project-event:${hash_canonical([project.project_id, event.kind, topic, event.text, at]).slice(0, 24)}`;
    const checksum = event.checksum ?? hash_canonical([event.text, event.metadata ?? {}, event.commit ?? null, event.file_path ?? null]);
    const key = `event:${event_id}`;
    const permission = project_permission(project.project_id);
    const world_kind = event_world[event.kind];
    const source_id = event.source_id ?? event.source_type ?? (event.subjective ? 'agent' : 'project-manual');
    const contract = {
        ...project_contract_to_memory(project.contract, project.project_id),
        requires_grounding: !event.subjective && project.contract.requires_source_citation,
        source_required: !event.subjective && project.contract.requires_source_citation,
        expires_if_unconfirmed: event.kind === 'code_fact' || project.contract.freshness_required,
    };
    const node: planned_node = {
        key,
        id: `project:${project.project_id}:${event.kind}:${hash_canonical([event_id, checksum, at]).slice(0, 32)}`,
        source_type: event.source_type ?? (event.subjective ? 'agent_inference' : 'project_fact'),
        external_id: event.external_id ?? event_id,
        title: topic,
        content: event.text,
        world_key: `project:${project.project_id}:${world_kind}`,
        zone: event.subjective ? 'endocortex' : 'exocortex',
        facet: event.kind === 'failure' || event.kind === 'bug' || event.kind === 'agent_state' ? 'reflective'
            : event.kind === 'session_turn' ? 'episodic'
            : event.kind === 'code_fact' || event.kind === 'skill' ? 'procedural' : 'semantic',
        valid_from: event.valid_from ?? event.observed_at ?? event.at ?? at,
        valid_to: null,
        observed_at: event.observed_at ?? event.at ?? at,
        recorded_at: at,
        version: String(event.metadata?.version ?? event.commit ?? checksum),
        checksum,
        url: event.url ?? null,
        timestamp_seconds: null,
        permission,
        contract,
        provenance: {
            connector_id: `project:${project.project_id}`,
            source_type: event.source_type ?? (event.subjective ? 'agent_inference' : 'project_fact'),
            external_id: event.external_id ?? event_id,
            url: event.url ?? null,
            version: String(event.metadata?.version ?? event.commit ?? checksum),
            checksum,
            recorded_at: at,
            metadata: { project_id: project.project_id, event_kind: event.kind },
        },
        entities: (event.entities ?? []).map((entity) => ({ ...entity, observed_at: event.observed_at ?? at, metadata: { ...entity, project_id: project.project_id } })),
        grounding_source: { id: source_id, kind: event.source_type === 'local_file' ? 'document' : event.source_type ? 'api' : 'manual', reliability: event.subjective ? 0.5 : 0.85 },
        metadata: {
            ...event.metadata,
            project_id: project.project_id,
            tenant_id: project.tenant_id,
            organization_id: project.organization_id,
            project_event_id: event_id,
            project_event_kind: event.kind,
            topic,
            status: event.status ?? null,
            priority: event.priority ?? null,
            owner: event.owner ?? null,
            rationale: event.rationale ?? null,
            alternatives_rejected: event.alternatives_rejected ?? [],
            repo: event.repo ?? null,
            branch: event.branch ?? null,
            commit: event.commit ?? null,
            file_path: event.file_path ?? null,
            line_start: event.line_start ?? null,
            line_end: event.line_end ?? null,
            checksum,
            files_touched: event.files_touched ?? [],
            next_actions: event.next_actions ?? [],
            citation: { source_type: event.source_type ?? 'project_fact', external_id: event.external_id ?? event_id, url: event.url ?? null, repo: event.repo ?? null, branch: event.branch ?? null, commit: event.commit ?? null, file_path: event.file_path ?? null, line_start: event.line_start ?? null, line_end: event.line_end ?? null, checksum },
        },
        conflict_behavior: event.kind === 'session_turn' || event.kind === 'session_summary' || (event.replace_current ?? replace_by_default.has(event.kind)) ? 'none' : 'contradict',
        vector,
    };
    const current = state.current_by_topic.get(`${event.kind}:${topic}`);
    // An identical event in the same millisecond plans the current node itself, which it must not supersede.
    const should_replace = (event.replace_current ?? replace_by_default.has(event.kind)) && current !== node.id;
    const plan: HydrographImportPlan = {
        connector_id: `project:${project.project_id}`,
        source_type: node.source_type,
        sync_item_id: event_id,
        recorded_at: at,
        nodes_to_create: [node],
        edges_to_create: [],
        worlds_to_create: [],
        entities_to_resolve: node.entities,
        grounding_refs: node.zone === 'exocortex' ? [{ node_key: key, source: node.grounding_source, ref: node.url ?? node.external_id }] : [],
        contracts: [{ node_key: key, contract }],
        provenance: [node.provenance],
        deletion_or_supersession_actions: current && should_replace ? [{ type: 'supersede', target_node_id: current, replacement_node_key: key, external_id: node.external_id, recorded_at: at, reason: `project ${event.kind} updated` }] : [],
        checksum,
        warnings: event.subjective ? ['subjective project inference; not external truth'] : [],
    };
    return { plan, event_id, node_id: node.id };
};

// applyImportPlan adds these to every node's metadata; they are derived from the plan, not part of
// the event's own semantics, so an exact retry compares the metadata without them.
const import_metadata_keys = new Set([
    'connector_id', 'source_type', 'external_id', 'title', 'url', 'version', 'checksum',
    'timestamp_seconds', 'connector_provenance', 'user_id', 'resolved_entities',
]);

// Normalizes metadata like SQLite JSON round-trips (Date -> ISO string, undefined keys omitted)
// without throwing on non-JSON values such as bigint that the in-memory store accepts.
const normalize_value = (value: unknown): unknown => {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (value instanceof Number || value instanceof String || value instanceof Boolean) return value.valueOf();
    if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : normalize_value(item)));
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .filter(([, entry]) => entry !== undefined)
                .map(([key, entry]) => [key, normalize_value(entry)]),
        );
    }
    return value;
};

const event_metadata = (metadata: Record<string, unknown>) => normalize_value(Object.fromEntries(
    Object.entries(metadata).filter(([key, value]) => value !== undefined && !import_metadata_keys.has(key)),
));

const planned_signature = (node: planned_node) => hash_canonical({
    content: node.content.trim(),
    title: node.title,
    source_type: node.source_type,
    external_id: node.external_id,
    url: node.url,
    version: node.version,
    source_id: node.zone === 'exocortex' ? node.grounding_source.id : null,
    zone: node.zone,
    facet: node.facet,
    valid_from: node.valid_from,
    observed_at: node.observed_at,
    recorded_at: node.recorded_at,
    checksum: node.checksum,
    metadata: event_metadata(node.metadata),
});

const persisted_signature = (node: HydroNode, facet: planned_node['facet']) => hash_canonical({
    content: node.content.raw.trim(),
    title: node.metadata.title ?? null,
    source_type: node.metadata.source_type ?? null,
    external_id: node.metadata.external_id ?? null,
    url: node.metadata.url ?? null,
    version: node.metadata.version ?? null,
    source_id: node.world.zone === 'exocortex' ? (node.provenance.source_trace[0]?.source_id ?? null) : null,
    zone: node.world.zone,
    facet: node.facets[facet] ? facet : null,
    valid_from: node.temporal.valid_from,
    observed_at: node.temporal.observed_at,
    recorded_at: node.temporal.recorded_at,
    checksum: node.metadata.checksum ?? null,
    metadata: event_metadata(node.metadata),
});

// vector, when given, is memory.embedImportContent(event.text), computed before the call.
export async function ingest_project_event(memory: long_memory, project: ProjectWorld, state: project_state, event: project_event, vector?: number[] | null): Promise<string> {
    return (await ingest_project_event_checked(memory, project, state, event, vector)).id;
}

// Applies an event once. A retry of an event the store already holds is reused as it is; a
// different event that hashes to the same node id is refused before it can supersede anything.
export async function ingest_project_event_checked(memory: long_memory, project: ProjectWorld, state: project_state, event: project_event, vector?: number[] | null): Promise<{ id: string; reused: boolean }> {
    const at = event.at ?? Date.now();
    const built = event_plan(project, state, event, at, vector);
    const planned = built.plan.nodes_to_create[0];
    const expected = planned_signature(planned);
    const existing = (await memory.explain(built.node_id)).node;
    if (existing) {
        if (persisted_signature(existing, planned.facet) !== expected) {
            throw new Error(`project event ${built.event_id} conflicts with existing memory ${existing.id}`);
        }
        if (existing.state.status === 'active' && existing.temporal.superseded_at === null && !state.nodes.has(existing.id)) {
            state.record(existing, event, built.event_id, false);
            project.updated_at = Math.max(project.updated_at, existing.temporal.recorded_at);
            return { id: existing.id, reused: false };
        }
        return { id: existing.id, reused: true };
    }
    await memory.applyImportPlan(built.plan);
    // Look the planned node up by id, not among the nodes this import created.
    const imported = (await memory.explain(built.node_id)).node;
    if (imported?.metadata.project_event_id !== built.event_id) throw new Error(`project event ${built.event_id} did not produce its planned node`);
    if (persisted_signature(imported, planned.facet) !== expected) {
        throw new Error(`project event ${built.event_id} conflicts with existing memory ${imported.id}`);
    }
    const replaced = built.plan.deletion_or_supersession_actions.length > 0;
    state.record(imported, event, built.event_id, replaced);
    project.updated_at = Math.max(project.updated_at, at);
    return { id: imported.id, reused: false };
}

export function scope_connector_plan(project: ProjectWorld, link: project_source_link, plan: HydrographImportPlan): HydrographImportPlan {
    const prefix = `project:${project.project_id}:source:${link.connector_id}:`;
    const world_keys = new Set(plan.worlds_to_create.map((world) => world.key));
    const node_keys = new Set(plan.nodes_to_create.map((node) => node.key));
    const map_world = (key: string) => `${prefix}world:${key}`;
    const map_node = (key: string) => `${prefix}node:${key}`;
    const permission = project_permission(project.project_id);
    return {
        ...plan,
        connector_id: `${link.connector_id}:project:${project.project_id}`,
        sync_item_id: `${project.project_id}:${plan.sync_item_id}`,
        worlds_to_create: plan.worlds_to_create.map((world) => ({
            ...world,
            key: map_world(world.key),
            parent_key: world.parent_key ? map_world(world.parent_key) : null,
            parent_world_id: world.parent_key ? undefined : project.world_ids[link.world_kind],
            contracts: { ...world.contracts, source_permission: { scope: 'project', user_ids: [], team_ids: [], project_ids: [project.project_id], source_id: link.connector_id } },
            metadata: { ...world.metadata, project_id: project.project_id, linked_connector_id: link.connector_id },
        })),
        nodes_to_create: plan.nodes_to_create.map((node) => ({
            ...node,
            key: map_node(node.key),
            id: `project:${project.project_id}:${node.id}`,
            world_key: world_keys.has(node.world_key) ? map_world(node.world_key) : node.world_key,
            permission,
            contract: { ...node.contract, source_permission: { scope: 'project', user_ids: [], team_ids: [], project_ids: [project.project_id], source_id: link.connector_id } },
            metadata: { ...node.metadata, project_id: project.project_id, linked_connector_id: link.connector_id, source_snapshot_ref: link.current_ref },
            provenance: { ...node.provenance, connector_id: `${link.connector_id}:project:${project.project_id}`, metadata: { ...node.provenance.metadata, project_id: project.project_id } },
        })),
        edges_to_create: plan.edges_to_create.map((edge) => ({ ...edge, key: `${prefix}edge:${edge.key}`, from: node_keys.has(edge.from) ? map_node(edge.from) : edge.from, to: node_keys.has(edge.to) ? map_node(edge.to) : edge.to, metadata: { ...edge.metadata, project_id: project.project_id } })),
        contracts: plan.contracts.map((item) => ({ ...item, node_key: node_keys.has(item.node_key) ? map_node(item.node_key) : item.node_key })),
        grounding_refs: plan.grounding_refs.map((item) => ({ ...item, node_key: node_keys.has(item.node_key) ? map_node(item.node_key) : item.node_key })),
        deletion_or_supersession_actions: plan.deletion_or_supersession_actions.map((action) => ({ ...action, replacement_node_key: action.replacement_node_key && node_keys.has(action.replacement_node_key) ? map_node(action.replacement_node_key) : action.replacement_node_key })),
        provenance: plan.provenance.map((item) => ({ ...item, connector_id: `${link.connector_id}:project:${project.project_id}`, metadata: { ...item.metadata, project_id: project.project_id } })),
    };
}

// What an import of a linked source left in the store: the ids of the nodes its plans created,
// collected from the store as it applied each plan, and the sync's report, or the error that
// stopped the import part way, after some plans may already have been applied.
export type project_source_import =
    | { ok: true; report: connector_sync_report; node_ids: string[] }
    | { ok: false; error: unknown; node_ids: string[] };

// Fetches the link's source and maps its changed items, scoped to the project; unless the sync is a
// dry run, imports them into the store and advances the connector's cursor. It reads only the link
// and the project's id and worlds, and changes no project state; record_project_sync records the
// result, whether the import finished or failed.
export async function import_project_source(memory: long_memory, project: ProjectWorld, link: project_source_link, options: connector_sync_options = {}): Promise<project_source_import> {
    const node_ids: string[] = [];
    const store = {
        explain: (id: string) => memory.explain(id),
        getConnectorCursor: (key: string) => memory.getConnectorCursor?.(key) ?? Promise.resolve(null),
        setConnectorCursor: (key: string, cursor: import('../connectors/sync_cursor.js').SyncCursor) => memory.setConnectorCursor?.(key, cursor) ?? Promise.resolve(),
        applyImportPlan: async (plan: HydrographImportPlan) => {
            const applied = await memory.applyImportPlan(plan);
            node_ids.push(...applied.node_ids);
            return applied;
        },
    };
    try {
        const report = await sync_connector(link.connector, store, {
            ...options,
            sync_owner: memory,
            cursor_key: `project:${project.project_id}:${link.connector.cursor_key ?? link.connector_id}`,
            default_permission: project_permission(project.project_id),
            transform_plan: (plan) => scope_connector_plan(project, link, plan),
        });
        return { ok: true, report, node_ids };
    } catch (error) {
        return { ok: false, error, node_ids };
    }
}

// Records an import of link in the project state: the connector nodes it wrote, also when it failed
// part way, since the store and the connector's cursor keep them; and, when it finished, its report
// as the connector's latest and the sync time. updated_at takes this call's time, never earlier
// than the state shows.
export async function record_project_sync(memory: long_memory, project: ProjectWorld, state: project_state, link: project_source_link, imported: project_source_import): Promise<void> {
    if (imported.ok) {
        state.record_sync(imported.report);
        link.last_synced_at = imported.report.completed_at;
    }
    if (imported.ok || imported.node_ids.length) project.updated_at = Math.max(project.updated_at, Date.now());
    for (const id of imported.node_ids) {
        const node = (await memory.explain(id)).node;
        if (!node) continue;
        state.nodes.set(id, { node_id: id, event_id: String(node.metadata.external_id ?? id), kind: 'connector', topic: String(node.metadata.title ?? node.content.summary), text: node.content.raw, status: node.state.status, at: node.temporal.recorded_at });
        const role = (node.metadata.analysis as Record<string, unknown> | undefined)?.role;
        if (role === 'source' || node.facets.procedural) state.code_nodes.add(id);
    }
}

export async function sync_project_source(memory: long_memory, project: ProjectWorld, state: project_state, link: project_source_link, options: connector_sync_options = {}): Promise<connector_sync_report> {
    const imported = await import_project_source(memory, project, link, options);
    await record_project_sync(memory, project, state, link, imported);
    if (!imported.ok) throw imported.error;
    return imported.report;
}
