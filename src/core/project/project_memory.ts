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
 *  file  : src/core/project/project_memory.ts
 *  usage : implements the LongMemory project memory component
 */


import { AsyncLocalStorage } from 'node:async_hooks';
import { hash_canonical } from '../hash/content_hash.js';
import { create_memory, type memory_explanation, type long_memory } from '../create_memory.js';
import { not_found_error, permission_error } from '../errors.js';
import type { HydroNode } from '../types/hydro_node.js';
import type { World } from '../types/world.js';
import type { Connector, connector_config } from '../connectors/connector.js';
import type { ConnectorRegistry } from '../connectors/connector_registry.js';
import type { connector_sync_options, connector_sync_report } from '../connectors/connector_ingest.js';
import type { HydrographImportPlan } from '../connectors/source_event.js';
import { get_project_context_packet, type project_context_packet } from './project_context.js';
import { get_project_decisions, type project_decision } from './project_decisions.js';
import { asset_event_text, skill_event_text } from './project_event_text.js';
import { import_project_source, ingest_project_event_checked, record_project_sync } from './project_ingest.js';
import { collect_project_contradictions, recall_project_memory, type project_recall_mode, type project_recall_query, type project_recall_result } from './project_recall.js';
import { project_state, type project_event, type project_source_link } from './project_state.js';
import { get_project_tasks, type project_task } from './project_tasks.js';
import {
    archive_project_skill, bind_project_skill, create_project_skill, get_project_skill, list_project_skills, match_project_skills,
    type project_skill, type project_skill_input, type project_skill_match,
} from './project_skills.js';
import {
    code_callers, code_callees, code_impact, code_symbols_from_nodes, search_code_symbols,
    type project_code_impact, type project_code_relation, type project_code_symbol,
} from './project_code_index.js';
import { import_project_session, list_project_sessions, type project_session, type project_session_input } from './project_sessions.js';
import {
    decide_memory_asset_access, get_memory_asset, govern_memory_asset, list_memory_assets, memory_asset_from_node, register_memory_asset, resolve_memory_asset_loadout,
    type memory_asset, type memory_asset_access, type memory_asset_decision, type memory_asset_input, type memory_asset_loadout, type memory_asset_loadout_input, type memory_asset_permission,
} from './project_assets.js';
import { build_agent_memory_manifest, type agent_memory_manifest, type agent_memory_manifest_input } from './project_agent_manifest.js';
import {
    normalize_project_contract,
    project_contract_to_memory,
    project_hierarchy,
    type ProjectMemoryContract,
    type ProjectWorld,
    type project_config,
    type project_world_kind,
    project_world_kinds,
} from './project_world.js';

export type project_memory_config = project_config & {
    memory?: long_memory;
    connector_registry?: ConnectorRegistry;
    readonly?: boolean;
    session_compaction?: false | { threshold?: number; retain?: number; chunk_size?: number; max_chars_per_turn?: number };
};

export type project_source_input = {
    connector_id: string;
    connector?: Connector;
    config?: connector_config;
    label?: string;
    current_ref?: string | null;
    world_kind?: project_world_kind;
};

export type project_sync_options = connector_sync_options & { current_ref?: string | null };

const source_world = (connector_id: string): project_world_kind => {
    if (connector_id === 'github' || ['gitlab', 'bitbucket', 'azure_devops', 'gitea', 'forgejo', 'codeberg'].includes(connector_id)) return 'repositories';
    if (['jira', 'linear', 'asana', 'trello', 'monday', 'clickup'].includes(connector_id)) return 'issues';
    if (connector_id.includes('deploy')) return 'deployments';
    return 'documents';
};

// Hydrated state is cached and shared across callers, so it must not encode one caller's identity.
// Asset events may enter it only when every project member can read them (project visibility with
// no deny ACL); restricted assets are served exclusively through per-caller asset checks.
const safe_hydrated_asset_node = (node: HydroNode): boolean => {
    if (node.metadata.project_event_kind !== 'asset') return true;
    const asset = memory_asset_from_node(node);
    return asset.visibility === 'project' && !asset.acl.some((entry) => entry.effect === 'deny');
};

const empty_project = (config: project_config, contract: ProjectMemoryContract, at: number): ProjectWorld => ({
    id: `project:${config.project_id}`,
    tenant_id: config.tenant_id,
    organization_id: config.organization_id ?? config.tenant_id,
    project_id: config.project_id,
    name: config.name,
    description: config.description ?? '',
    root_world_id: '',
    world_ids: Object.fromEntries(project_world_kinds.map((kind) => [kind, ''])) as Record<project_world_kind, string>,
    linked_sources: [],
    active_goals: [],
    active_constraints: [],
    current_architecture_summary: null,
    current_decisions: [],
    unresolved_questions: [],
    open_tasks: [],
    coding_conventions: [],
    deployment_targets: [],
    risk_register: [],
    contract,
    created_at: at,
    updated_at: at,
});

// The vectors a write started embedding before its turn, by the text each one embeds.
type turn_vectors = ReadonlyMap<string, Promise<number[] | null>>;

// The project managers whose write section the current asynchronous call runs inside, each with the
// vectors the write that holds the section started before its turn.
const write_sections = new AsyncLocalStorage<ReadonlyMap<project_memory, turn_vectors>>();

// Runs work once tail settles. Returns work's result and the queue's next tail, which settles with
// it but holds neither its value nor its error, so a queue keeps no finished result alive.
const run_after = <T>(tail: Promise<void>, work: () => Promise<T>): [Promise<T>, Promise<void>] => {
    const run = tail.then(work);
    return [run, run.then(() => undefined, () => undefined)];
};

export class project_memory {
    readonly memory: long_memory;
    readonly connector_registry: ConnectorRegistry | undefined;
    private readonly states = new Map<string, project_state>();
    private readonly owns_memory: boolean;
    private readonly max_context_tokens: number;
    private readonly readonly: boolean;
    private readonly session_compaction: false | { threshold: number; retain: number; chunk_size: number; max_chars_per_turn: number };
    private writes: Promise<void> = Promise.resolve();
    private readonly connector_syncs = new WeakMap<Connector, Promise<void>>();
    private readonly ref_versions = new WeakMap<project_source_link, number>();

    constructor(config: project_memory_config) {
        const compact = config.session_compaction;
        this.session_compaction = compact === false ? false : { threshold: compact?.threshold ?? 32, retain: compact?.retain ?? 8, chunk_size: compact?.chunk_size ?? 8, max_chars_per_turn: compact?.max_chars_per_turn ?? 240 };
        if (this.session_compaction && (!Number.isSafeInteger(this.session_compaction.threshold) || this.session_compaction.threshold < 2
            || !Number.isSafeInteger(this.session_compaction.retain) || this.session_compaction.retain < 1 || this.session_compaction.retain >= this.session_compaction.threshold
            || !Number.isSafeInteger(this.session_compaction.chunk_size) || this.session_compaction.chunk_size < 1
            || !Number.isSafeInteger(this.session_compaction.max_chars_per_turn) || this.session_compaction.max_chars_per_turn < 1)) throw new Error('invalid session compaction configuration');
        this.memory = config.memory ?? create_memory({
            store: config.store ?? (config.db_path ? 'sqlite' : 'memory'),
            db_path: config.db_path,
            tenant_id: config.tenant_id,
            user_id: `project:${config.project_id}`,
            readonly: config.readonly,
        });
        this.owns_memory = !config.memory;
        this.connector_registry = config.connector_registry;
        this.max_context_tokens = config.max_context_tokens ?? 2048;
        this.readonly = config.readonly ?? false;
    }

    createProject(config: project_config): Promise<ProjectWorld> {
        return this.serialized(async () => {
            if (this.states.has(config.project_id)) return this.states.get(config.project_id)!.project;
            const at = config.created_at ?? Date.now();
            const contract = normalize_project_contract(config.contract);
            let worlds = await this.memory.listWorlds();
            const existing = worlds.some((world) => world.metadata.project_id === config.project_id && world.metadata.hierarchy === 'project');
            if (!existing) {
                if (this.readonly) throw new permission_error('read_only', `project hierarchy does not exist and the memory is read-only: ${config.project_id}`);
                const plan: HydrographImportPlan = {
                    connector_id: `project:${config.project_id}`,
                    source_type: 'project_system',
                    sync_item_id: `project-create:${config.project_id}`,
                    recorded_at: at,
                    nodes_to_create: [],
                    edges_to_create: [],
                    worlds_to_create: project_hierarchy(config, contract, at),
                    entities_to_resolve: [],
                    grounding_refs: [],
                    contracts: [],
                    provenance: [],
                    deletion_or_supersession_actions: [],
                    checksum: `project:${config.project_id}:${at}`,
                    warnings: [],
                };
                await this.memory.applyImportPlan(plan);
                worlds = await this.memory.listWorlds();
            }
            return this.build_state(config, at, worlds, !this.readonly);
        });
    }

    // Reads open an existing hierarchy without retaining a creation path: only createProject may
    // apply the initial plan or upgrade worlds that a previous version did not create.
    openProject(config: project_config): Promise<ProjectWorld> {
        return this.serialized(async () => {
            if (this.states.has(config.project_id)) return this.states.get(config.project_id)!.project;
            const at = config.created_at ?? Date.now();
            const worlds = await this.memory.listWorlds();
            const existing = worlds.some((world) => world.metadata.project_id === config.project_id && world.metadata.hierarchy === 'project');
            if (!existing) throw new not_found_error(`project hierarchy does not exist: ${config.project_id}`);
            return this.build_state(config, at, worlds, false);
        });
    }

    getProject(project_id: string): ProjectWorld {
        return this.state(project_id).project;
    }

    linkSourceToProject(project_id: string, source: project_source_input): Promise<ProjectWorld> {
        return this.link_source(project_id, source, false);
    }

    // Links the source unless the project already links its connector, and returns the project
    // either way, so overlapping first syncs of one connector all succeed and link it once.
    linkSourceIfAbsent(project_id: string, source: project_source_input): Promise<ProjectWorld> {
        return this.link_source(project_id, source, true);
    }

    async ingestProjectEvent(project_id: string, event: project_event): Promise<string> {
        const state = this.state(project_id);
        // The event takes its place in the write queue when it is called, and its vector, which
        // depends only on its text, is computed while earlier writes run. Its turn awaits the
        // vector, so a failed embedding fails this write before it reads any state.
        return this.serialized(async () => {
            const timed = { ...event, at: event.at ?? Date.now() };
            const embedded = await this.turn_vector(event.text);
            const { id, reused } = await ingest_project_event_checked(this.memory, state.project, state, timed, embedded);
            if (!reused) this.rebuild_summary(state);
            if (event.kind === 'session_turn' && this.session_compaction && typeof event.metadata?.session_id === 'string') {
                const session_id = event.metadata.session_id;
                if (state.active_session_turn_count(session_id) >= this.session_compaction.threshold) {
                    const session = (await list_project_sessions(this.memory, state, state.active_session_turn_ids(session_id))).find((item) => item.session_id === session_id);
                    if (session) await this.compactSessionTurns(project_id, session);
                }
            }
            return id;
        }, () => [event.text]);
    }

    async dismissConflict(project_id: string, edge_id: string): Promise<void> {
        await this.serialized(async () => {
            const state = this.state(project_id);
            if (!(await collect_project_contradictions(this.memory, state)).some((edge) => edge.edge_id === edge_id)) throw new not_found_error(`conflict not found: ${edge_id}`);
            await this.ingestProjectEvent(project_id, {
                kind: 'reference', topic: `dismissed:${edge_id}`, text: `Dismissed project contradiction ${edge_id}`,
                replace_current: true, metadata: { dismissed_conflict_id: edge_id },
            });
        });
    }

    async reportConflicts(project_id: string, offset = 0, limit = 20): Promise<{ count: number; conflicts: import('./project_recall.js').project_contradiction_warning[] }> {
        const conflicts = await collect_project_contradictions(this.memory, this.state(project_id));
        return { count: conflicts.length, conflicts: conflicts.slice(offset, offset + limit).map((conflict) => ({ ...conflict, text_a: null, text_b: null })) };
    }

    async archiveMemory(project_id: string, memory_id: string): Promise<void> {
        await this.serialized(async () => {
            const state = this.state(project_id);
            if (!state.nodes.has(memory_id)) throw new not_found_error(`memory not found: ${memory_id}`);
            const at = Date.now();
            await this.memory.applyImportPlan({
                connector_id: `project:${project_id}`, source_type: 'project_system', sync_item_id: `archive:${memory_id}:${at}`,
                recorded_at: at, nodes_to_create: [], edges_to_create: [], worlds_to_create: [], entities_to_resolve: [],
                grounding_refs: [], contracts: [], provenance: [],
                deletion_or_supersession_actions: [{ type: 'source_deleted', target_node_id: memory_id, replacement_node_key: null, external_id: memory_id, recorded_at: at, reason: 'project memory archived' }],
                checksum: `archive:${memory_id}:${at}`, warnings: [],
            });
            state.mark_session_archived(memory_id);
            for (const [key, id] of state.current_by_topic) if (id === memory_id) state.current_by_topic.delete(key);
            this.rebuild_summary(state);
        });
    }

    // The sync fetches, maps and imports the source's items outside the write queue, since that
    // reads only the link and the project's worlds, and starts embedding the source's asset, whose
    // text depends only on the link; it then records the nodes it wrote, the sync times and the
    // asset in its turn. A sync that fails part way still records the nodes it wrote before it
    // rethrows. Syncs through one connector run one at a time, in call order, since each starts
    // from the cursor the one before it left.
    async syncProjectSource(project_id: string, connector_id: string, options: project_sync_options = {}): Promise<connector_sync_report> {
        const state = this.state(project_id);
        const link = state.sources.get(connector_id);
        if (!link) throw new not_found_error(`connector is not linked to project ${project_id}: ${connector_id}`);
        const version_before = this.ref_versions.get(link) ?? 0;
        return this.in_connector_order(link.connector, async () => {
            const next_ref = options.current_ref !== undefined ? options.current_ref : link.current_ref;
            const effective = options.current_ref !== undefined ? { ...link, current_ref: next_ref } : link;
            const imported = await import_project_source(this.memory, state.project, effective, options);
            const asset = imported.ok && !imported.report.dry_run && imported.report.node_ids.length
                && (link.world_kind === 'documents' || link.world_kind === 'repositories')
                ? link.world_kind === 'documents'
                    ? { type: 'llm_wiki' as const, description: `Structured document pages and linkable project knowledge from ${link.label}` }
                    : { type: 'code_graph' as const, description: `Repository symbols, files, calls, and impact paths from ${link.label}` }
                : null;
            return this.serialized(async () => {
                await record_project_sync(this.memory, state.project, state, link, imported);
                if (!imported.ok) throw imported.error;
                const report = imported.report;
                // Commit the sync's ref only on a clean non-dry-run sync when no setProjectSourceRef ran meanwhile.
                if (!report.dry_run && report.failures.length === 0 && options.current_ref !== undefined && (this.ref_versions.get(link) ?? 0) === version_before) {
                    link.current_ref = next_ref;
                }
                const summary = state.project.linked_sources.find((item) => item.connector_id === connector_id);
                if (summary) {
                    summary.current_ref = link.current_ref;
                    summary.last_synced_at = report.completed_at;
                }
                if (asset) {
                    const { type, description } = asset;
                    const asset_id = `asset:${type}:${connector_id}`;
                    const prior = await this.getAsset(project_id, asset_id);
                    // The asset takes its time in this turn, as every write does, not the import's
                    // completion time, which earlier writes in the queue may have passed.
                    await this.registerAsset(project_id, {
                        asset_id, type, name: link.label, description,
                        owner_id: 'project', source_type: link.source_type, source_ref: effective.current_ref ?? connector_id,
                        content_ref: `longmemory://project/${encodeURIComponent(project_id)}/asset/${encodeURIComponent(asset_id)}`,
                        status: prior?.status ?? 'candidate', visibility: prior?.visibility ?? 'project', confidence: report.failures.length ? 0.6 : 0.9,
                        labels: [connector_id, link.source_type, link.world_kind],
                        payload: {
                            connector_id, world_id: state.project.world_ids[link.world_kind], snapshot_ref: effective.current_ref,
                            node_count: report.node_ids.length, tool_name: type === 'llm_wiki' ? 'longmemory_project_context' : 'longmemory_code_graph',
                        },
                        metadata: { sync_completed_at: report.completed_at, failure_count: report.failures.length },
                    });
                }
                return report;
            }, () => asset ? [asset_event_text(asset.type, link.label, asset.description)] : []);
        });
    }

    setProjectSourceRef(project_id: string, connector_id: string, current_ref: string): void {
        const state = this.state(project_id);
        const link = state.sources.get(connector_id);
        if (!link) throw new not_found_error(`connector is not linked to project ${project_id}: ${connector_id}`);
        this.ref_versions.set(link, (this.ref_versions.get(link) ?? 0) + 1);
        link.current_ref = current_ref;
        const summary = state.project.linked_sources.find((item) => item.connector_id === connector_id);
        if (summary) summary.current_ref = current_ref;
        state.project.updated_at = Math.max(state.project.updated_at, Date.now());
    }

    recallProject(project_id: string, query: project_recall_query, mode: project_recall_mode): Promise<project_recall_result> {
        const state = this.state(project_id);
        return recall_project_memory(this.memory, state.project, state, query, mode);
    }

    async getProjectContext(
        project_id: string,
        task: string,
        token_budget = this.max_context_tokens,
        agent_id?: string,
        framework?: string,
        access: Partial<Pick<memory_asset_loadout_input, 'user_id' | 'team_ids' | 'roles' | 'task_id'>> = {},
    ): Promise<project_context_packet> {
        const state = this.state(project_id);
        const loadout = await this.resolveAssetLoadout(project_id, { ...access, query: task, agent_id, framework, include_unbound: true, token_budget });
        const selected_skill_ids = new Set(loadout.selected.filter((item) => item.asset.type === 'skill').map((item) => String(item.asset.payload.skill_id ?? '')));
        const match_access: memory_asset_access = {
            ...(access.user_id !== undefined ? { user_id: access.user_id } : {}),
            ...(access.team_ids !== undefined ? { team_ids: access.team_ids } : {}),
            ...(access.roles !== undefined ? { roles: access.roles } : {}),
            ...(access.task_id !== undefined ? { task_id: access.task_id } : {}),
            ...(agent_id ? { agent_id } : {}),
            ...(framework ? { framework } : {}),
        };
        const skills = (await this.matchSkills(project_id, task, agent_id, 5, match_access)).filter((match) => selected_skill_ids.has(match.skill.skill_id));
        return get_project_context_packet(this.memory, state.project, state, task, token_budget, skills, loadout);
    }

    getProjectDecisions(project_id: string): Promise<project_decision[]> {
        const state = this.state(project_id);
        return get_project_decisions(this.memory, state);
    }

    getProjectTasks(project_id: string): Promise<project_task[]> {
        const state = this.state(project_id);
        return get_project_tasks(this.memory, state);
    }

    // The skill's event and its asset's event take their text from the input alone, so both start
    // embedding before the write waits for its turn.
    createSkill(project_id: string, input: project_skill_input, access?: memory_asset_access): Promise<project_skill> {
        this.state(project_id);
        return this.serialized(() => create_project_skill(this, project_id, input, access), () => [
            skill_event_text(input.name, input.description, input.instructions),
            asset_event_text('skill', input.name, input.description),
        ]);
    }

    getSkill(project_id: string, skill_id: string): Promise<project_skill | null> {
        this.state(project_id);
        return get_project_skill(this, project_id, skill_id);
    }

    listSkills(project_id: string, include_archived = false): Promise<project_skill[]> {
        this.state(project_id);
        return list_project_skills(this, project_id, include_archived);
    }

    matchSkills(project_id: string, query: string, agent_id?: string, limit = 5, access?: memory_asset_access): Promise<project_skill_match[]> {
        this.state(project_id);
        return match_project_skills(this, project_id, query, agent_id, limit, access);
    }

    bindSkill(project_id: string, skill_id: string, agent_ids: string[], at?: number, access?: memory_asset_access): Promise<project_skill> {
        this.state(project_id);
        return this.serialized(() => bind_project_skill(this, project_id, skill_id, agent_ids, at, access));
    }

    archiveSkill(project_id: string, skill_id: string, at?: number, access?: memory_asset_access): Promise<project_skill> {
        this.state(project_id);
        return this.serialized(() => archive_project_skill(this, project_id, skill_id, at, access));
    }

    async searchCodeSymbols(project_id: string, query: string, limit = 20): Promise<project_code_symbol[]> {
        return search_code_symbols(await this.code_symbols(project_id), query, limit);
    }

    async getCodeCallers(project_id: string, symbol: string): Promise<project_code_relation[]> {
        return code_callers(await this.code_symbols(project_id), symbol);
    }

    async getCodeCallees(project_id: string, symbol: string): Promise<project_code_relation[]> {
        return code_callees(await this.code_symbols(project_id), symbol);
    }

    async getCodeImpact(project_id: string, symbol: string, max_depth = 5): Promise<project_code_impact[]> {
        return code_impact(await this.code_symbols(project_id), symbol, max_depth);
    }

    importSession(project_id: string, input: project_session_input): Promise<project_session> {
        return this.serialized(async () => {
            const state = this.state(project_id);
            const session = await import_project_session(this.memory, state.project, state, input);
            const asset_id = input.asset_id ?? `asset:chat_memory:${session.session_id}`;
            await this.registerAsset(project_id, {
                asset_id, type: 'chat_memory', name: input.asset_name ?? `${session.provider} session ${session.session_id}`,
                description: `${session.message_count} imported conversation turns for ${session.agent_id}`,
                owner_id: session.agent_id, source_type: session.provider, source_ref: session.source_ref,
                content_ref: `longmemory://project/${encodeURIComponent(project_id)}/asset/${encodeURIComponent(asset_id)}`,
                status: input.asset_status ?? 'candidate', visibility: input.asset_visibility ?? 'agent', confidence: 0.7, labels: [session.provider, session.agent_id],
                bindings: [{ target_type: 'agent', target_id: session.agent_id, injection_mode: 'summary', priority: 0.6, required: false, enabled: true, created_by: session.agent_id }],
                payload: { session_id: session.session_id, agent_id: session.agent_id, provider: session.provider, message_count: session.message_count, summary: `${session.message_count} imported turns from ${session.provider}` },
                metadata: { ...input.metadata, started_at: session.started_at, ended_at: session.ended_at }, at: session.ended_at,
            });
            await this.compactSessionTurns(project_id, session);
            return session;
        });
    }

    private async compactSessionTurns(project_id: string, session: project_session): Promise<void> {
        if (!this.session_compaction) return;
        const { threshold, retain, chunk_size, max_chars_per_turn } = this.session_compaction;
        if (session.node_ids.length < threshold) return;
        const active = await list_project_sessions(this.memory, this.state(project_id), this.state(project_id).active_session_turn_ids(session.session_id));
        const older = (active.find((item) => item.session_id === session.session_id)?.node_ids ?? []).slice(0, -retain);
        const candidates = (await Promise.all(older.map((id) => this.memory.explain(id))))
            .flatMap(({ node }) => node && node.state.status === 'active' && node.temporal.superseded_at === null ? [node] : []);
        for (let offset = 0; offset < candidates.length; offset += chunk_size) {
            const chunk = candidates.slice(offset, offset + chunk_size);
            const nodes = chunk;
            const ids = nodes.map((node) => node.id);
            const start = hash_canonical(ids).slice(0, 24);
            const text = nodes.map((node) => {
                const role = String(node.metadata.session_role ?? 'turn');
                const content = Array.from((node.content.summary || node.content.raw).trim());
                return `${role}: ${content.slice(0, max_chars_per_turn).join('')}${content.length > max_chars_per_turn ? '…' : ''}`;
            }).join('\n');
            const at = nodes.at(-1)!.temporal.observed_at + 1;
            const summary_id = await this.ingestProjectEvent(project_id, {
                id: `session-summary:${session.session_id}:${start}`, kind: 'session_summary', topic: `${session.session_id}:${start}`,
                text, at, subjective: true, source_type: 'agent_session_summary', source_id: session.provider,
                metadata: { compacted_session_id: session.session_id, compacted_memory_ids: ids, summary_method: 'extracted-claims', agent_id: session.agent_id },
            });
            await this.memory.applyImportPlan({
                connector_id: `project:${project_id}`, source_type: 'agent_session_summary', sync_item_id: `compact:${session.session_id}:${start}`,
                recorded_at: at, nodes_to_create: [], worlds_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [],
                edges_to_create: nodes.filter((node) => node.state.status !== 'superseded').map((node) => ({
                    key: `compact:${node.id}`, from: summary_id, to: node.id, type: 'supersedes' as const,
                    confidence: 1, weight: 1, valid_from: at, valid_to: null, observed_at: at, recorded_at: at,
                    metadata: { reason: 'session compaction', session_id: session.session_id },
                })),
                deletion_or_supersession_actions: [], checksum: `compact:${session.session_id}:${start}`, warnings: [],
            });
            for (const id of ids) this.state(project_id).mark_session_archived(id);
        }
    }

    /** Resume an interrupted compaction or apply current compaction settings to an existing session. */
    compactSession(project_id: string, session_id: string): Promise<void> {
        return this.serialized(async () => {
            const session = (await list_project_sessions(this.memory, this.state(project_id))).find((item) => item.session_id === session_id);
            if (!session) throw new not_found_error(`session ${session_id} not found in project ${project_id}`);
            await this.compactSessionTurns(project_id, session);
        });
    }

    listSessions(project_id: string): Promise<project_session[]> {
        return list_project_sessions(this.memory, this.state(project_id));
    }

    // The asset's event takes its text from the input alone, so it starts embedding before the write
    // waits for its turn.
    registerAsset(project_id: string, input: memory_asset_input, access?: memory_asset_access): Promise<memory_asset> {
        this.state(project_id);
        return this.serialized(() => register_memory_asset(this, project_id, input, access), () => [asset_event_text(input.type, input.name, input.description)]);
    }

    getAsset(project_id: string, asset_id: string): Promise<memory_asset | null> {
        this.state(project_id);
        return get_memory_asset(this, project_id, asset_id);
    }

    listAssets(project_id: string, include_terminal = false): Promise<memory_asset[]> {
        this.state(project_id);
        return list_memory_assets(this, project_id, include_terminal);
    }

    governAsset(project_id: string, asset_id: string, patch: Parameters<typeof govern_memory_asset>[3], access?: memory_asset_access): Promise<memory_asset> {
        this.state(project_id);
        return this.serialized(() => govern_memory_asset(this, project_id, asset_id, patch, access));
    }

    resolveAssetLoadout(project_id: string, input: memory_asset_loadout_input): Promise<memory_asset_loadout> {
        this.state(project_id);
        return resolve_memory_asset_loadout(this, project_id, input);
    }

    async decideAssetAccess(project_id: string, asset_id: string, context: memory_asset_access, permission: memory_asset_permission): Promise<memory_asset_decision> {
        const asset = await this.getAsset(project_id, asset_id);
        if (!asset) return { allowed: false, permission, reason: `asset ${asset_id} was not found in project ${project_id}`, matched_acl: null };
        return decide_memory_asset_access(asset, context, permission);
    }

    buildAgentManifest(project_id: string, input: agent_memory_manifest_input): Promise<agent_memory_manifest> {
        this.state(project_id);
        return build_agent_memory_manifest(this, project_id, input);
    }

    async explainProjectMemory(project_id: string, memory_id: string): Promise<memory_explanation> {
        const state = this.state(project_id);
        if (!state.nodes.has(memory_id)) throw new not_found_error(`memory ${memory_id} does not belong to project ${project_id}`);
        return this.memory.explain(memory_id);
    }

    async close(): Promise<void> {
        if (this.owns_memory) await this.memory.close();
    }

    private async link_source(project_id: string, source: project_source_input, if_absent: boolean): Promise<ProjectWorld> {
        const state = this.state(project_id);
        // True when the connector is linked and the caller accepts that; linkSourceToProject refuses it.
        const already_linked = () => {
            if (!state.sources.has(source.connector_id)) return false;
            if (if_absent) return true;
            throw new Error(`connector already linked to project ${project_id}: ${source.connector_id}`);
        };
        if (already_linked()) return state.project;
        const connector = source.connector ?? this.connector_registry?.load(source.connector_id, source.config ?? {});
        if (!connector) throw new Error(`connector registry is required to link connector ${source.connector_id}`);
        // Connecting reads no project state, so it runs outside the write section; the link is
        // checked again inside it in case another write linked the same connector meanwhile.
        await connector.connect(source.config ?? {});
        if (!await connector.testConnection()) throw new Error(`connector connection failed: ${source.connector_id}`);
        return this.serialized(async () => {
            if (already_linked()) return state.project;
            const linked_at = Date.now();
            const link: project_source_link = {
                connector_id: source.connector_id,
                source_type: connector.source_type,
                label: source.label ?? source.connector_id,
                current_ref: source.current_ref ?? null,
                linked_at,
                last_synced_at: null,
                connector,
                world_kind: source.world_kind ?? source_world(source.connector_id),
            };
            state.sources.set(source.connector_id, link);
            state.project.linked_sources.push({ connector_id: link.connector_id, source_type: link.source_type, label: link.label, current_ref: link.current_ref, linked_at, last_synced_at: null });
            state.project.updated_at = Math.max(state.project.updated_at, linked_at);
            return state.project;
        });
    }

    // Runs work once every earlier write to this manager has settled. Each write then reads the
    // prior event, picks what it supersedes, takes its time and updates the summary in one order,
    // the order a replay of the store follows for events that take their time here. texts returns
    // the event texts work ingests that depend only on the call's input: their embeddings start
    // now, so they run while earlier writes do, and turn_vector hands them to work's ingests. A
    // write that another write of this manager calls runs inline instead of waiting for itself; a
    // text the outer write did not start embeds in the outer write's turn.
    private serialized<T>(work: () => Promise<T>, texts: () => readonly string[] = () => []): Promise<T> {
        const held = write_sections.getStore();
        if (held?.has(this)) return work();
        let early: readonly string[] = [];
        // Input that breaks the types can make texts throw; none start early, and work rejects it.
        try { early = texts(); } catch { early = []; }
        const vectors = new Map(early.map((text) => [text, this.memory.embedImportContent(text)]));
        // The turn awaits each vector; the catch only keeps a failed one from counting as unhandled
        // until then, or when the turn refuses the write before it ingests that text.
        for (const vector of vectors.values()) vector.catch(() => undefined);
        const [run, tail] = run_after(this.writes, () => write_sections.run(new Map([...(held ?? []), [this, vectors]]), work));
        this.writes = tail;
        return run;
    }

    // The vector of text for an event the current turn ingests: the one its write started before the
    // turn, or a new embedding for a text that depends on state the turn read. It first awaits every
    // vector the write started, so a failed embedding fails the write before it stores its first event.
    private async turn_vector(text: string): Promise<number[] | null> {
        const started = write_sections.getStore()?.get(this) ?? new Map<string, Promise<number[] | null>>();
        await Promise.all(started.values());
        return started.get(text) ?? this.memory.embedImportContent(text);
    }

    // Runs work once every earlier sync through connector has settled, a failed one included, so
    // each sync reads the cursor the one before it left and advances it in call order.
    private in_connector_order<T>(connector: Connector, work: () => Promise<T>): Promise<T> {
        const [run, tail] = run_after(this.connector_syncs.get(connector) ?? Promise.resolve(), work);
        this.connector_syncs.set(connector, tail);
        return run;
    }

    private state(project_id: string): project_state {
        const state = this.states.get(project_id);
        if (!state) throw new not_found_error(`unknown project: ${project_id}`);
        return state;
    }

    private async build_state(config: project_config, at: number, worlds: World[], upgrade: boolean): Promise<ProjectWorld> {
        const root = worlds.find((world) => world.metadata.project_id === config.project_id && world.metadata.hierarchy === 'project');
        if (!root) throw new not_found_error(`project hierarchy was not created: ${config.project_id}`);
        const stored_contract = root.metadata.contract && typeof root.metadata.contract === 'object' && !Array.isArray(root.metadata.contract)
            ? normalize_project_contract(root.metadata.contract as Partial<ProjectMemoryContract>)
            : null;
        const contract = normalize_project_contract({ ...(stored_contract ?? {}), ...(config.contract ?? {}) });
        let current = worlds;
        const missing_kinds = project_world_kinds.filter((kind) => !current.some((world) => world.metadata.project_id === config.project_id && world.metadata.hierarchy === kind));
        if (missing_kinds.length && upgrade) {
            const contracts = project_contract_to_memory(contract, config.project_id);
            await this.memory.applyImportPlan({
                connector_id: `project:${config.project_id}`,
                source_type: 'project_system',
                sync_item_id: `project-upgrade:${config.project_id}:${missing_kinds.join(',')}`,
                recorded_at: at,
                nodes_to_create: [], edges_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [],
                worlds_to_create: missing_kinds.map((kind) => ({
                    key: `project:${config.project_id}:${kind}`, name: kind.replace(/_/g, ' '), parent_key: null,
                    parent_world_id: root.id, zone: kind === 'agent_sessions' ? 'endocortex' : 'mixed', contracts,
                    metadata: { hierarchy: kind, tenant_id: config.tenant_id, organization_id: config.organization_id ?? config.tenant_id, project_id: config.project_id },
                    created_at: at,
                })),
                deletion_or_supersession_actions: [], checksum: `project-upgrade:${config.project_id}:${missing_kinds.join(',')}`, warnings: [],
            });
            current = await this.memory.listWorlds();
        }
        const project = empty_project(config, contract, at);
        project.root_world_id = root.id;
        for (const kind of project_world_kinds) {
            const world = current.find((item) => item.metadata.project_id === config.project_id && item.metadata.hierarchy === kind);
            if (!world && upgrade && !this.readonly) throw new not_found_error(`project ${config.project_id} is missing ${kind} world`);
            project.world_ids[kind] = world?.id ?? root.id;
        }
        const state = new project_state(project);
        this.states.set(config.project_id, state);
        await this.hydrate(state);
        return project;
    }

    private async hydrate(state: project_state): Promise<void> {
        const recalled = await this.memory.recall({
            text: '', mode: 'historical', now: Date.now(), valid_time: Date.now(), world_id: state.project.root_world_id,
            permission_context: { project_ids: [state.project.project_id], node_allowed: safe_hydrated_asset_node },
        });
        if (!('timeline' in recalled)) return;
        const entries = recalled.timeline.entries.filter((entry) => entry.node.metadata.project_id === state.project.project_id && safe_hydrated_asset_node(entry.node));
        const safe_assets = new Set(entries
            .filter((entry) => entry.node.metadata.project_event_kind === 'asset')
            .map((entry) => String(entry.node.metadata.asset_id ?? '')));
        // Skill events are governed by their asset record; fail closed when the asset was filtered
        // out or is missing so restricted skill text cannot enter shared state.
        const safe_entries = entries.filter((entry) => {
            if (entry.node.metadata.project_event_kind !== 'skill') return true;
            const skill_id = String(entry.node.metadata.skill_id ?? '');
            return entry.node.metadata.skill_visibility === 'project' && Boolean(skill_id) && safe_assets.has(`asset:skill:${skill_id}`);
        });
        for (const entry of safe_entries) {
            const node = entry.node;
            const kind = node.metadata.project_event_kind;
            if (typeof kind === 'string') {
                const event: project_event = {
                    id: String(node.metadata.project_event_id ?? node.id),
                    kind: kind as project_event['kind'],
                    text: node.content.raw,
                    topic: String(node.metadata.topic ?? kind),
                    at: node.temporal.recorded_at,
                    status: typeof node.metadata.status === 'string' ? node.metadata.status as project_event['status'] : undefined,
                    files_touched: Array.isArray(node.metadata.files_touched) ? node.metadata.files_touched as string[] : [],
                    next_actions: Array.isArray(node.metadata.next_actions) ? node.metadata.next_actions as string[] : [],
                    alternatives_rejected: Array.isArray(node.metadata.alternatives_rejected) ? node.metadata.alternatives_rejected as string[] : [],
                    repo: typeof node.metadata.repo === 'string' ? node.metadata.repo : undefined,
                    branch: typeof node.metadata.branch === 'string' ? node.metadata.branch : undefined,
                    commit: typeof node.metadata.commit === 'string' ? node.metadata.commit : undefined,
                    file_path: typeof node.metadata.file_path === 'string' ? node.metadata.file_path : undefined,
                    line_start: typeof node.metadata.line_start === 'number' ? node.metadata.line_start : undefined,
                    line_end: typeof node.metadata.line_end === 'number' ? node.metadata.line_end : undefined,
                    checksum: typeof node.metadata.checksum === 'string' ? node.metadata.checksum : undefined,
                    rationale: typeof node.metadata.rationale === 'string' ? node.metadata.rationale : undefined,
                    owner: typeof node.metadata.owner === 'string' ? node.metadata.owner : undefined,
                    priority: typeof node.metadata.priority === 'string' ? node.metadata.priority as project_event['priority'] : undefined,
                    metadata: node.metadata,
                };
                state.record(node, event, event.id as string);
                state.project.updated_at = Math.max(state.project.updated_at, node.temporal.recorded_at);
            } else {
                state.nodes.set(node.id, { node_id: node.id, event_id: String(node.metadata.external_id ?? node.id), kind: 'connector', topic: String(node.metadata.title ?? node.content.summary), text: node.content.raw, status: node.state.status, at: node.temporal.recorded_at });
                const analysis = node.metadata.analysis as Record<string, unknown> | undefined;
                if (analysis?.role === 'source' || node.facets.procedural) state.code_nodes.add(node.id);
            }
        }
        this.rebuild_summary(state);
    }

    private async code_symbols(project_id: string): Promise<project_code_symbol[]> {
        const state = this.state(project_id);
        const nodes = await Promise.all([...state.code_nodes].map(async (id) => (await this.memory.explain(id)).node));
        return code_symbols_from_nodes(nodes.filter((node): node is NonNullable<typeof node> => !!node && node.state.status === 'active'));
    }

    // Derives the project summary from the current active node of each topic in recorded order, so
    // live ingests and a cold hydrate replay always produce the same summary arrays and order.
    private rebuild_summary(state: project_state): void {
        const active = [...state.current_by_topic.values()]
            .map((id) => state.nodes.get(id))
            .filter((record): record is NonNullable<typeof record> => !!record)
            .sort((left, right) => (left.valid_from ?? left.at) - (right.valid_from ?? right.at) || left.at - right.at);
        const push_unique = (values: string[], text: string) => {
            if (!values.includes(text)) values.push(text);
        };
        const active_goals: string[] = [];
        const active_constraints: string[] = [];
        let current_architecture_summary: string | null = null;
        const current_decisions: string[] = [];
        const unresolved_questions: string[] = [];
        const open_tasks: string[] = [];
        const coding_conventions: string[] = [];
        const deployment_targets: string[] = [];
        const risk_register: string[] = [];
        for (const record of active) {
            if (record.kind === 'goal') push_unique(active_goals, record.text);
            else if (record.kind === 'constraint' || record.kind === 'requirement') push_unique(active_constraints, record.text);
            else if (record.kind === 'architecture') current_architecture_summary = record.text;
            else if (record.kind === 'decision') push_unique(current_decisions, record.text);
            else if (record.kind === 'question') push_unique(unresolved_questions, record.text);
            else if (record.kind === 'task' && !['completed', 'resolved', 'stale'].includes(record.status ?? 'open')) push_unique(open_tasks, record.text);
            else if (record.kind === 'convention' || record.kind === 'preference') push_unique(coding_conventions, record.text);
            else if (record.kind === 'deployment') push_unique(deployment_targets, record.text);
            else if (record.kind === 'risk') push_unique(risk_register, record.text);
        }
        state.project.active_goals = active_goals;
        state.project.active_constraints = active_constraints;
        state.project.current_architecture_summary = current_architecture_summary;
        state.project.current_decisions = current_decisions;
        state.project.unresolved_questions = unresolved_questions;
        state.project.open_tasks = open_tasks;
        state.project.coding_conventions = coding_conventions;
        state.project.deployment_targets = deployment_targets;
        state.project.risk_register = risk_register;
    }
}

export async function create_project_memory(config: project_memory_config): Promise<project_memory> {
    const manager = new project_memory(config);
    await manager.createProject(config);
    return manager;
}

export { create_project_memory as createProjectMemory };

export const linkSourceToProject = (manager: project_memory, project_id: string, source: project_source_input) => manager.linkSourceToProject(project_id, source);
export const linkSourceIfAbsent = (manager: project_memory, project_id: string, source: project_source_input) => manager.linkSourceIfAbsent(project_id, source);
export const ingestProjectEvent = (manager: project_memory, project_id: string, event: project_event) => manager.ingestProjectEvent(project_id, event);
export const syncProjectSource = (manager: project_memory, project_id: string, connector_id: string, options?: project_sync_options) => manager.syncProjectSource(project_id, connector_id, options);
export const recallProject = (manager: project_memory, project_id: string, query: project_recall_query, mode: project_recall_mode) => manager.recallProject(project_id, query, mode);
export const getProjectContext = (manager: project_memory, project_id: string, task: string, token_budget?: number, agent_id?: string, framework?: string, access?: Partial<Pick<memory_asset_loadout_input, 'user_id' | 'team_ids' | 'roles' | 'task_id'>>) => manager.getProjectContext(project_id, task, token_budget, agent_id, framework, access);
export const getProjectDecisions = (manager: project_memory, project_id: string) => manager.getProjectDecisions(project_id);
export const getProjectTasks = (manager: project_memory, project_id: string) => manager.getProjectTasks(project_id);
export const createProjectSkill = (manager: project_memory, project_id: string, input: project_skill_input, access?: memory_asset_access) => manager.createSkill(project_id, input, access);
export const getProjectSkill = (manager: project_memory, project_id: string, skill_id: string) => manager.getSkill(project_id, skill_id);
export const listProjectSkills = (manager: project_memory, project_id: string, include_archived?: boolean) => manager.listSkills(project_id, include_archived);
export const matchProjectSkills = (manager: project_memory, project_id: string, query: string, agent_id?: string, limit?: number, access?: memory_asset_access) => manager.matchSkills(project_id, query, agent_id, limit, access);
export const bindProjectSkill = (manager: project_memory, project_id: string, skill_id: string, agent_ids: string[], at?: number, access?: memory_asset_access) => manager.bindSkill(project_id, skill_id, agent_ids, at, access);
export const archiveProjectSkill = (manager: project_memory, project_id: string, skill_id: string, at?: number, access?: memory_asset_access) => manager.archiveSkill(project_id, skill_id, at, access);
export const searchProjectCodeSymbols = (manager: project_memory, project_id: string, query: string, limit?: number) => manager.searchCodeSymbols(project_id, query, limit);
export const getProjectCodeCallers = (manager: project_memory, project_id: string, symbol: string) => manager.getCodeCallers(project_id, symbol);
export const getProjectCodeCallees = (manager: project_memory, project_id: string, symbol: string) => manager.getCodeCallees(project_id, symbol);
export const getProjectCodeImpact = (manager: project_memory, project_id: string, symbol: string, max_depth?: number) => manager.getCodeImpact(project_id, symbol, max_depth);
export const importProjectSession = (manager: project_memory, project_id: string, input: project_session_input) => manager.importSession(project_id, input);
export const listProjectSessions = (manager: project_memory, project_id: string) => manager.listSessions(project_id);
export const registerMemoryAsset = (manager: project_memory, project_id: string, input: memory_asset_input) => manager.registerAsset(project_id, input);
export const getMemoryAsset = (manager: project_memory, project_id: string, asset_id: string) => manager.getAsset(project_id, asset_id);
export const listMemoryAssets = (manager: project_memory, project_id: string, include_terminal?: boolean) => manager.listAssets(project_id, include_terminal);
export const governMemoryAsset = (manager: project_memory, project_id: string, asset_id: string, patch: Parameters<typeof govern_memory_asset>[3], access?: memory_asset_access) => manager.governAsset(project_id, asset_id, patch, access);
export const resolveMemoryAssetLoadout = (manager: project_memory, project_id: string, input: memory_asset_loadout_input) => manager.resolveAssetLoadout(project_id, input);
export const decideMemoryAssetAccess = (manager: project_memory, project_id: string, asset_id: string, context: memory_asset_access, permission: memory_asset_permission) => manager.decideAssetAccess(project_id, asset_id, context, permission);
export const buildAgentMemoryManifest = (manager: project_memory, project_id: string, input: agent_memory_manifest_input) => manager.buildAgentManifest(project_id, input);
export const explainProjectMemory = (manager: project_memory, project_id: string, memory_id: string) => manager.explainProjectMemory(project_id, memory_id);
