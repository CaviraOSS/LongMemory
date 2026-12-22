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
 *  file  : src/core/project/project_state.ts
 *  usage : implements the LongMemory project state component
 */


import type { connector_sync_report } from '../connectors/connector_ingest.js';
import type { Connector } from '../connectors/connector.js';
import type { HydroNode } from '../types/hydro_node.js';
import type { ProjectWorld, project_source_summary, project_world_kind } from './project_world.js';

export type project_event_kind = 'architecture' | 'decision' | 'requirement' | 'goal' | 'constraint' | 'task' | 'bug' | 'failure' | 'preference' | 'convention' | 'deployment' | 'risk' | 'question' | 'reference' | 'agent_state' | 'session_turn' | 'session_summary' | 'code_fact' | 'manual_fact' | 'skill' | 'asset';

export type project_event = {
    id?: string;
    kind: project_event_kind;
    text: string;
    topic?: string;
    at?: number;
    observed_at?: number;
    valid_from?: number;
    source_type?: string;
    external_id?: string;
    url?: string;
    source_id?: string;
    subjective?: boolean;
    replace_current?: boolean;
    entities?: Array<{ name: string; type?: 'person' | 'place' | 'organization' | 'project' | 'concept' | 'thing' | 'unknown'; aliases?: string[] }>;
    status?: 'open' | 'blocked' | 'completed' | 'stale' | 'active' | 'resolved';
    priority?: 'low' | 'medium' | 'high' | 'critical';
    owner?: string;
    repo?: string;
    branch?: string;
    commit?: string;
    file_path?: string;
    line_start?: number;
    line_end?: number;
    checksum?: string;
    alternatives_rejected?: string[];
    rationale?: string;
    files_touched?: string[];
    next_actions?: string[];
    metadata?: Record<string, unknown>;
};

export type project_node_record = {
    node_id: string;
    event_id: string;
    kind: project_event_kind | 'connector';
    topic: string;
    text: string;
    status: string | null;
    at: number;
    valid_from?: number;
};

export type project_source_link = project_source_summary & {
    connector: Connector;
    world_kind: project_world_kind;
};

export type agent_continuity_state = {
    last_active_task: string | null;
    current_plan: string[];
    pending_questions: string[];
    files_touched: string[];
    proposed_changes: string[];
    rejected_approaches: string[];
    test_results: string[];
    known_failures: string[];
    next_actions: string[];
    updated_at: number;
};

export class project_state {
    readonly nodes = new Map<string, project_node_record>();
    readonly current_by_topic = new Map<string, string>();
    readonly sources = new Map<string, project_source_link>();
    // The latest sync report of each connector, by the report's connector_id, without its plans.
    readonly sync_reports: connector_sync_report[] = [];
    readonly code_nodes = new Set<string>();
    readonly decision_nodes = new Set<string>();
    readonly task_nodes = new Set<string>();
    readonly convention_nodes = new Set<string>();
    readonly failure_nodes = new Set<string>();
    readonly risk_nodes = new Set<string>();
    readonly question_nodes = new Set<string>();
    readonly goal_nodes = new Set<string>();
    readonly constraint_nodes = new Set<string>();
    readonly deployment_nodes = new Set<string>();
    readonly skill_nodes = new Set<string>();
    readonly session_nodes = new Set<string>();
    private readonly active_session_by_node = new Map<string, string>();
    private readonly active_sessions = new Map<string, Set<string>>();
    readonly asset_nodes = new Set<string>();
    agent: agent_continuity_state = {
        last_active_task: null, current_plan: [], pending_questions: [], files_touched: [], proposed_changes: [],
        rejected_approaches: [], test_results: [], known_failures: [], next_actions: [], updated_at: 0,
    };

    constructor(readonly project: ProjectWorld) { }

    // Keeps report as its connector's latest, without the plans: the caller of the sync received
    // them with the report, and they hold the content of every item the sync mapped, so keeping
    // every report would grow the state with each sync for as long as the state is kept.
    record_sync(report: connector_sync_report): void {
        const kept = { ...report, plans: [] };
        const prior = this.sync_reports.findIndex((item) => item.connector_id === report.connector_id);
        if (prior < 0) this.sync_reports.push(kept);
        else this.sync_reports[prior] = kept;
    }

    active_session_turn_count(session_id: string): number {
        return this.active_sessions.get(session_id)?.size ?? 0;
    }

    active_session_turn_ids(session_id: string): readonly string[] {
        return [...(this.active_sessions.get(session_id) ?? [])];
    }

    mark_session_archived(node_id: string): void {
        const session_id = this.active_session_by_node.get(node_id);
        if (session_id === undefined) return;
        this.active_session_by_node.delete(node_id);
        const nodes = this.active_sessions.get(session_id)!;
        nodes.delete(node_id);
        if (nodes.size === 0) this.active_sessions.delete(session_id);
    }

    record(node: HydroNode, event: project_event, event_id: string, replaced = false): void {
        this.mark_session_archived(node.id);
        if (event.kind === 'session_turn' && typeof node.metadata.session_id === 'string' && node.state.status === 'active' && node.temporal.superseded_at === null) {
            const session_id = node.metadata.session_id;
            this.active_session_by_node.set(node.id, session_id);
            let nodes = this.active_sessions.get(session_id);
            if (!nodes) { nodes = new Set(); this.active_sessions.set(session_id, nodes); }
            nodes.add(node.id);
        }
        const topic = event.topic ?? event.kind;
        const at = event.at ?? node.temporal.recorded_at;
        const valid_from = node.temporal.valid_from;
        this.nodes.set(node.id, { node_id: node.id, event_id, kind: event.kind, topic, text: event.text, status: event.status ?? null, at, valid_from });
        if (node.state.status === 'active' && node.temporal.superseded_at === null) {
            const key = `${event.kind}:${topic}`;
            const prior_id = this.current_by_topic.get(key);
            const prior = prior_id ? this.nodes.get(prior_id) : undefined;
            const prior_valid = prior?.valid_from ?? prior?.at ?? -Infinity;
            const prior_at = prior?.at ?? -Infinity;
            // A node that superseded the prior topic node always becomes current; otherwise match
            // timeline_builder's (valid_from, recorded_at) ordering so live and hydrate agree.
            if (replaced || !prior || valid_from > prior_valid || (valid_from === prior_valid && at >= prior_at)) {
                this.current_by_topic.delete(key);
                this.current_by_topic.set(key, node.id);
            }
        }
        const target = event.kind === 'decision' ? this.decision_nodes
            : event.kind === 'task' ? this.task_nodes
                : event.kind === 'convention' || event.kind === 'preference' ? this.convention_nodes
                    : event.kind === 'failure' || event.kind === 'bug' ? this.failure_nodes
                        : event.kind === 'risk' ? this.risk_nodes
                            : event.kind === 'question' ? this.question_nodes
                                : event.kind === 'goal' ? this.goal_nodes
                                    : event.kind === 'constraint' || event.kind === 'requirement' ? this.constraint_nodes
                                        : event.kind === 'deployment' ? this.deployment_nodes
                                            : event.kind === 'code_fact' ? this.code_nodes
                                                : event.kind === 'skill' ? this.skill_nodes
                                                    : event.kind === 'session_turn' ? this.session_nodes
                                                        : event.kind === 'asset' ? this.asset_nodes : null;
        target?.add(node.id);
        if (event.kind === 'agent_state') this.agent = {
            last_active_task: event.topic ?? event.text,
            current_plan: Array.isArray(event.metadata?.current_plan) ? event.metadata.current_plan as string[] : [],
            pending_questions: Array.isArray(event.metadata?.pending_questions) ? event.metadata.pending_questions as string[] : [],
            files_touched: event.files_touched ?? [],
            proposed_changes: Array.isArray(event.metadata?.proposed_changes) ? event.metadata.proposed_changes as string[] : [],
            rejected_approaches: event.alternatives_rejected ?? [],
            test_results: Array.isArray(event.metadata?.test_results) ? event.metadata.test_results as string[] : [],
            known_failures: Array.isArray(event.metadata?.known_failures) ? event.metadata.known_failures as string[] : [],
            next_actions: event.next_actions ?? [],
            updated_at: node.temporal.recorded_at,
        };
    }
}
