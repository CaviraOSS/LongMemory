/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ / __ `__ / __ / ___/ / / /
*   / /___/ /_/ / / / /_/ / / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2022  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/mcp/tools/recall.ts
*  usage : implements the LongMemory recall component
*/

import type { McpServer as mcp_server_sdk } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { mcp_runtime } from '../runtime.js';
import { recall_schema } from '../schemas/tool_schemas.js';
import { recall_permission, resolve_project } from '../security/permissions.js';
import { includes_vectors, run_audited_tool } from './common.js';
import { empty_recall, read_scopes, merge_scoped_recall, per_space_budget, scoped_project, type recall_item } from './read_scope.js';
import { build_context_packet, type AssociativeRecallResult, type GroundedRecallResult, type HistoricalRecallResult, type StrictRecallResult, type TimelineEntry } from '../../core/recall/index.js';
import type { HydroNode } from '../../core/types/hydro_node.js';

type ranked_recall = StrictRecallResult | AssociativeRecallResult | GroundedRecallResult;
type recall_result = ranked_recall | HistoricalRecallResult;
// A memory as a ranked recall mode returns it; historical recall returns a timeline instead.
type ranked_item = ranked_recall['items'][number];
type trace_candidate = ranked_recall['trace']['candidates'][number];

// A recall ranks every memory in scope, but returns only the ones its token-budgeted context
// includes, and those as ids and scores: their text is already in context.text, and
// longmemory_explain returns a full record. The response grows with the budget, not with the
// store or the size of a record. A caller that asks for vectors gets the full records, since
// that is where the vectors are.
const reply_item = (item: ranked_item, full_records: boolean): recall_item => {
    if ('grounding_score' in item) {
        const score = item.grounding_score;
        return full_records
            ? { ...item, score }
            : { node: { id: item.node.id }, score, fact_ref: item.fact_ref, freshness: item.freshness, reconciliation: item.reconciliation };
    }
    return full_records ? item : { node: { id: item.node.id }, score: item.score };
};

const context_items = (items: readonly ranked_item[], included: ReadonlySet<string>, full_records: boolean): recall_item[] =>
    items.filter((item) => included.has(item.node.id)).map((item) => reply_item(item, full_records));

// The trace explains the memories the reply returns: it keeps the context's candidates and
// counts the rest, which the trace's retrieved, accepted and rejected totals already summarize.
const context_trace = <trace extends { candidates: readonly trace_candidate[] }>(trace: trace, included: ReadonlySet<string>) => {
    const candidates = trace.candidates.filter((candidate) => included.has('memory_id' in candidate ? candidate.memory_id : candidate.id));
    return { ...trace, candidates, omitted_candidates: trace.candidates.length - candidates.length };
};

const shape_ranked = (result: ranked_recall, full_records: boolean) => {
    const included = new Set(result.context.items.map((node) => node.id));
    const compact = {
        trace: context_trace(result.trace, included),
        items: context_items(result.items, included, full_records),
        context: { ...result.context, items: result.context.items.map((node) => ({ id: node.id })) },
    };
    if (!full_records && 'hopfield' in result && result.hopfield) {
        const { best, weights } = result.hopfield;
        return {
            ...result,
            ...compact,
            hopfield: {
                best: best && included.has(best.id) ? best : null,
                weights: weights.filter((item) => included.has(item.id)),
            },
        };
    }
    return { ...result, ...compact };
};

// Historical recall returns every relevant version of every memory, so the reply keeps only the
// versions that fit the token budget, ranking those valid or believed at the query time, then the
// current ones, then the most recently recorded. Entries keep their ids, times and labels; their
// records come only with vectors.
const query_rank = (entry: TimelineEntry) => Number(entry.valid_at_query || entry.believed_at_query) * 2 + Number(entry.is_current);

const shape_historical = (result: HistoricalRecallResult, budget: number, full_records: boolean, limit?: number) => {
    const { timeline, trace } = result;
    const ranked = [...timeline.entries].sort((a, b) => query_rank(b) - query_rank(a) || b.recorded_at - a.recorded_at);
    const limited = limit === undefined ? ranked : ranked.slice(0, limit);
    const context = build_context_packet(limited, budget, { query_terms: trace.intent.terms });
    const included = new Set(context.items.map((node) => node.id));
    const kept = timeline.entries.filter((entry) => included.has(entry.id));
    const entries = full_records ? kept : kept.map(({ node: _node, ...entry }) => entry);
    const nodes = (list: readonly HydroNode[]) => list.filter((node) => included.has(node.id)).map((node) => full_records ? node : { id: node.id });
    const chains = timeline.chains
        .map((chain) => ({ ...chain, ordered: chain.ordered.filter((id) => included.has(id)) }))
        .filter((chain) => chain.ordered.length > 0);
    return {
        items: kept.map((entry) => full_records ? { node: entry.node } : { node: { id: entry.id } }),
        timeline: {
            entries,
            chains,
            world_truth_at_time: nodes(timeline.world_truth_at_time),
            agent_belief_at_time: nodes(timeline.agent_belief_at_time),
            current_truth: nodes(timeline.current_truth),
        },
        context: { ...context, items: context.items.map((node) => ({ id: node.id })) },
        tokens_used: context.tokens_used,
        budget,
        item_count: kept.length,
        bundled_items: context.bundled_items,
        within_budget: context.within_budget,
        trace: { ...trace, chains, entries: kept.map((entry) => entry.id), omitted_entries: timeline.entries.length - kept.length },
    };
};

const sanitize_recall = (result: unknown): unknown => {
    if (!result || typeof result !== 'object') return result;
    const value = result as Record<string, any>;
    let next = value;
    if (next.trace && typeof next.trace === 'object' && Array.isArray(next.trace.candidates)) {
        next = {
            ...next,
            trace: {
                ...next.trace,
                candidates: next.trace.candidates.filter((candidate: Record<string, unknown>) => candidate.accepted === true || candidate.included === true),
            },
        };
    }
    // context.items is always a subset of items[].node (same recall pass); keep the
    // one full copy in items[] and collapse the context duplicate to an id reference.
    if (Array.isArray(next.items) && next.context && Array.isArray(next.context.items)) {
        const full_node_ids = new Set(next.items.map((item: Record<string, any>) => item.node?.id).filter(Boolean));
        next = {
            ...next,
            context: {
                ...next.context,
                items: next.context.items.map((node: Record<string, any>) => full_node_ids.has(node?.id) ? { id: node.id } : node),
            },
        };
    }
    return next;
};

// The reply body of one space's recall, the same for a single-space and an all-spaces recall.
const shape_recall = (result: recall_result, budget: number, full_records: boolean, limit?: number) =>
    'timeline' in result ? shape_historical(result, budget, full_records, limit) : shape_ranked(result, full_records);

// An all-spaces entry: the space's reply body, with the fields a ranked body lacks defaulted.
const recall_entry = (space: { id: string; label: string }, body: ReturnType<typeof shape_recall>) => ({
    ...empty_recall(256),
    ...body,
    space: space.id,
    space_label: space.label,
    project_missing: false,
    item_count: body.items.length,
});

export function register_recall_tool(server: mcp_server_sdk, runtime: mcp_runtime): void {
    server.registerTool('longmemory_recall', {
        description: 'Recall memory as budgeted context and concise hits. Use k to limit hits and verbose for full diagnostics; recall gates always apply.',
        inputSchema: recall_schema,
        annotations: { readOnlyHint: true, idempotentHint: true },
    }, async (input) => run_audited_tool(runtime, 'longmemory_recall', input, async () => {
        const scopes = read_scopes(runtime, input.space);
        const budget = input.token_budget ?? 256;
        const full_records = includes_vectors(input);
        const verbose = input.verbose === true;
        const k = input.k ?? (verbose ? undefined : 8);
        if (scopes === 'all') {
            const scoped_budget = per_space_budget(budget, runtime.spaces.length);
            const results = [];
            for (const space of runtime.spaces) {
                const child = runtime.for_space(space.id);
                try {
                    const project_id = child.resolve_project_id(resolve_project(child.access, input.project_id));
                    const project = await scoped_project(child, project_id);
                    if (project === null) {
                        results.push({ space: space.id, space_label: space.label, project_missing: true, ...empty_recall(scoped_budget) });
                        continue;
                    }
                    const world_id = project.getProject(project_id).root_world_id;
                    const result = await child.memory.recall({
                        text: input.query,
                        mode: input.mode,
                        token_budget: scoped_budget,
                        k,
                        world_id,
                        permission_context: recall_permission(child.access, input.user_id, project_id),
                    });
                    results.push(verbose
                        ? { space: space.id, space_label: space.label, project_missing: false, ...(sanitize_recall(result) as Record<string, unknown>) }
                        : recall_entry(space, shape_recall(result, scoped_budget, full_records, k)));
                } catch (error) {
                    // One inaccessible or damaged partition must not hide the other spaces' results.
                    results.push({
                        space: space.id,
                        space_label: space.label,
                        project_missing: false,
                        error: error instanceof Error ? error.message : String(error),
                        ...empty_recall(scoped_budget),
                    });
                }
            }
            return merge_scoped_recall(results, budget);
        }

        const space = scopes[0];
        const child = runtime.for_space(space.id);
        const project_id = child.resolve_project_id(resolve_project(child.access, input.project_id));
        const project = await scoped_project(child, project_id);
        if (project === null) {
            return { project_id, space: space.id, space_label: space.label, project_missing: true, ...empty_recall(budget) };
        }

        const world_id = project.getProject(project_id).root_world_id;
        const result = await child.memory.recall({
            text: input.query,
            mode: input.mode,
            token_budget: budget,
            k,
            world_id,
            permission_context: recall_permission(child.access, input.user_id, project_id),
        });
        return verbose
            ? { ...(sanitize_recall(result) as Record<string, unknown>), space: space.id, space_label: space.label }
            : {
                ...shape_recall(result, budget, full_records, k),
                space: space.id,
                space_label: space.label,
            };
    }));
}
