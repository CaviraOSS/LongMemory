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
 *  file  : src/core/project/project_context.ts
 *  usage : implements the LongMemory project context component
 */


import { count_tokens } from '../recall/context_builder.js';
import type { long_memory } from '../create_memory.js';
import { get_project_decisions, type project_decision } from './project_decisions.js';
import { get_project_tasks, type project_task } from './project_tasks.js';
import { recall_project_memory, type project_citation, type project_contradiction_warning, type project_recalled_memory } from './project_recall.js';
import type { ProjectWorld } from './project_world.js';
import type { project_state } from './project_state.js';
import type { project_skill_match } from './project_skills.js';
import type { memory_asset_loadout } from './project_assets.js';

export type project_context_packet = {
    project_summary: string;
    current_goal: string | null;
    hard_constraints: string[];
    relevant_architecture: string[];
    relevant_files: Array<{ path: string; commit: string | null; memory_id: string; stale: boolean }>;
    active_decisions: project_decision[];
    open_tasks: project_task[];
    known_failures: string[];
    matched_skills: project_skill_match[];
    asset_loadout: memory_asset_loadout | null;
    retrieved_memories: project_recalled_memory[];
    contradictions: project_contradiction_warning[];
    citations: project_citation[];
    suggested_next_steps: string[];
    debug_trace: Record<string, unknown> & { tokens_used: number; token_budget: number; within_budget: boolean };
};

const texts = async (memory: long_memory, ids: Iterable<string>): Promise<string[]> => {
    const values = await Promise.all([...ids].map((id) => memory.explain(id)));
    return values.flatMap((item) => item.node && item.node.state.status === 'active' ? [item.node.content.raw] : []);
};

const fit_text = (text: string, budget: number): string => {
    if (count_tokens(text) <= budget) return text;
    const points = Array.from(text);
    let low = 0;
    let high = points.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (count_tokens(`${points.slice(0, middle).join('')}…`) <= budget) low = middle;
        else high = middle - 1;
    }
    return low ? `${points.slice(0, low).join('')}…` : '';
};

export async function get_project_context_packet(memory: long_memory, project: ProjectWorld, state: project_state, task: string, token_budget = 2048, skill_matches: project_skill_match[] = [], asset_loadout: memory_asset_loadout | null = null): Promise<project_context_packet> {
    const recalled = await recall_project_memory(memory, project, state, { text: task, token_budget, k: 50 }, 'project_planning');
    const code = await recall_project_memory(memory, project, state, { text: task, token_budget, k: 50 }, 'project_code');
    const decisions = (await get_project_decisions(memory, state)).filter((item) => item.current);
    const tasks = (await get_project_tasks(memory, state)).filter((item) => !['completed', 'resolved', 'stale'].includes(item.status));
    const architecture = (await Promise.all([...state.nodes.values()].filter((item) => item.kind === 'architecture').map((item) => memory.explain(item.node_id))))
        .flatMap((item) => item.node?.state.status === 'active' ? [item.node.content.raw] : []);
    const constraints = await texts(memory, state.constraint_nodes);
    const failures = [...new Set([...(await texts(memory, state.failure_nodes)), ...state.agent.known_failures])];
    const packet: project_context_packet = {
        project_summary: project.description || project.name,
        current_goal: (await texts(memory, state.goal_nodes))[0] ?? state.agent.last_active_task,
        hard_constraints: constraints,
        relevant_architecture: architecture,
        relevant_files: code.code_facts.filter((item) => item.file_path).map((item) => ({ path: item.file_path as string, commit: item.commit, memory_id: item.memory_id, stale: item.stale })),
        active_decisions: decisions,
        open_tasks: tasks,
        known_failures: failures,
        matched_skills: [],
        asset_loadout: asset_loadout ? { ...asset_loadout, selected: [], tokens_used: 0 } : null,
        retrieved_memories: [...recalled.memories, ...code.memories],
        contradictions: [],
        citations: [...recalled.citations, ...code.citations],
        suggested_next_steps: state.agent.next_actions.length ? state.agent.next_actions : tasks.slice(0, 5).map((item) => item.task),
        debug_trace: { task, project_world_id: project.root_world_id, planning: recalled.debug_trace, code: code.debug_trace, tokens_used: 0, token_budget, within_budget: true },
    };
    // These fields are returned even when recall selects no memories.
    const fixed_tokens = () => count_tokens(JSON.stringify({
        project_summary: packet.project_summary,
        current_goal: packet.current_goal,
        hard_constraints: packet.hard_constraints,
        relevant_architecture: packet.relevant_architecture,
        active_decisions: packet.active_decisions,
        open_tasks: packet.open_tasks,
        known_failures: packet.known_failures,
        contradictions: packet.contradictions,
        suggested_next_steps: packet.suggested_next_steps,
    }));
    const initial_fixed_tokens = fixed_tokens();
    if (fixed_tokens() > token_budget) {
        const text_limit = Math.floor(token_budget / 4);
        packet.project_summary = fit_text(packet.project_summary, text_limit);
        if (packet.current_goal) packet.current_goal = fit_text(packet.current_goal, text_limit);
        packet.hard_constraints = packet.hard_constraints.map((item) => fit_text(item, text_limit));
        packet.relevant_architecture = packet.relevant_architecture.map((item) => fit_text(item, text_limit));
        packet.known_failures = packet.known_failures.map((item) => fit_text(item, text_limit));
        packet.suggested_next_steps = packet.suggested_next_steps.map((item) => fit_text(item, text_limit));
    }
    const prune = <K extends 'suggested_next_steps' | 'known_failures' | 'relevant_architecture' | 'open_tasks' | 'active_decisions' | 'hard_constraints'>(field: K) => {
        if (fixed_tokens() <= token_budget) return;
        const items = packet[field];
        let low = 0;
        let high = items.length;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            packet[field] = items.slice(0, middle) as project_context_packet[K];
            if (fixed_tokens() <= token_budget) low = middle;
            else high = middle - 1;
        }
        packet[field] = items.slice(0, low) as project_context_packet[K];
    };
    for (const field of ['suggested_next_steps', 'known_failures', 'relevant_architecture', 'open_tasks', 'active_decisions', 'hard_constraints'] as const) {
        prune(field);
    }
    if (fixed_tokens() > token_budget) packet.current_goal = null;
    if (fixed_tokens() > token_budget) {
        const summary = Array.from(packet.project_summary);
        let low = 0;
        let high = summary.length;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            packet.project_summary = summary.slice(0, middle).join('');
            if (fixed_tokens() <= token_budget) low = middle;
            else high = middle - 1;
        }
        packet.project_summary = summary.slice(0, low).join('');
    }
    const retained_fixed_tokens = fixed_tokens();
    let omitted_tokens = Math.max(0, initial_fixed_tokens - retained_fixed_tokens);
    let used = retained_fixed_tokens;
    for (const [index, conflict] of recalled.contradictions.entries()) {
        const cost = count_tokens(JSON.stringify(conflict));
        if (used + cost > token_budget) {
            omitted_tokens += recalled.contradictions.slice(index).reduce((total, item) => total + count_tokens(JSON.stringify(item)), 0);
            break;
        }
        packet.contradictions.push(conflict);
        used += cost;
    }
    packet.debug_trace.contradiction_count = recalled.debug_trace.contradiction_count;
    packet.debug_trace.contradictions_returned = packet.contradictions.length;
    if (asset_loadout && packet.asset_loadout) {
        for (const item of asset_loadout.selected) {
            if (used + item.estimated_tokens > token_budget) {
                omitted_tokens += item.estimated_tokens;
                packet.asset_loadout.excluded.push({ asset_id: item.asset.asset_id, reason: 'project context token budget exceeded' });
                continue;
            }
            packet.asset_loadout.selected.push(item);
            packet.asset_loadout.tokens_used += item.estimated_tokens;
            used += item.estimated_tokens;
        }
        packet.asset_loadout.within_budget = used <= token_budget;
    }
    for (const match of skill_matches) {
        const cost = count_tokens(JSON.stringify(match));
        if (used + cost > token_budget) { omitted_tokens += cost; continue; }
        packet.matched_skills.push(match);
        used += cost;
    }
    const selected: project_recalled_memory[] = [];
    for (const memory_item of packet.retrieved_memories) {
        const cost = count_tokens(memory_item.node.content.summary || memory_item.node.content.raw);
        if (used + cost > token_budget) { omitted_tokens += cost; continue; }
        selected.push(memory_item);
        used += cost;
    }
    packet.retrieved_memories = selected;
    const selected_ids = new Set(selected.map((item) => item.node.id));
    packet.citations = packet.citations.filter((citation) => selected_ids.has(citation.memory_id));
    packet.relevant_files = packet.relevant_files.filter((file) => selected_ids.has(file.memory_id));
    packet.debug_trace.tokens_used = used;
    packet.debug_trace.within_budget = used <= token_budget;
    memory.recordContextSavings?.(omitted_tokens);
    return packet;
}
