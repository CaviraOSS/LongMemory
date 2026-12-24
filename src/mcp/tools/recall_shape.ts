/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ / __ `__ / __ / ___/ / / /
*   / /___/ /_/ / / / / /_/ / / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2022  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/mcp/tools/recall_shape.ts
*  usage : compact recall views shared by MCP and REST entry points
*/

import { build_context_packet, type AssociativeRecallResult, type GroundedRecallResult, type HistoricalRecallResult, type StrictRecallResult, type TimelineEntry } from '../../core/recall/index.js';
import type { HydroNode } from '../../core/types/hydro_node.js';
import { empty_recall, type recall_item } from './read_scope.js';

export type ranked_recall = StrictRecallResult | AssociativeRecallResult | GroundedRecallResult;
export type recall_result = ranked_recall | HistoricalRecallResult;
type ranked_item = ranked_recall['items'][number];
type trace_candidate = ranked_recall['trace']['candidates'][number];

// A recall ranks every memory in scope, but returns only the ones its token-budgeted context
// includes, and those as ids and scores: their text is already in context.text, and
// longmemory_explain returns a full record. The response grows with the budget, not with the
// store or the size of a record. A caller that asks for full records gets them.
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
const context_trace = <trace extends { candidates: readonly trace_candidate[]; retrieved: number }>(trace: trace, included: ReadonlySet<string>) => {
    const candidates = trace.candidates.filter((candidate) => included.has('memory_id' in candidate ? candidate.memory_id : candidate.id));
    const total = 'grounded_accepted' in trace ? trace.candidates.length : trace.retrieved;
    return { ...trace, candidates, omitted_candidates: total - candidates.length };
};

const shape_ranked = (result: ranked_recall, full_records: boolean, verbose = false) => {
    if (verbose) {
        return {
            ...result,
            items: result.items.map((item) => reply_item(item, true)),
        };
    }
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
// records come only with full records (or verbose: true, which returns the complete timeline).
const query_rank = (entry: TimelineEntry) => Number(entry.valid_at_query || entry.believed_at_query) * 2 + Number(entry.is_current);

const shape_historical = (result: HistoricalRecallResult, budget: number, full_records: boolean, k?: number, verbose = false) => {
    const { timeline, trace } = result;
    const ranked = [...timeline.entries].sort((a, b) => query_rank(b) - query_rank(a) || b.recorded_at - a.recorded_at);
    if (verbose) {
        const context = build_context_packet(ranked, budget, { query_terms: trace.intent.terms });
        return {
            items: timeline.entries.map((entry) => ({ node: entry.node })),
            timeline,
            context,
            tokens_used: context.tokens_used,
            budget,
            item_count: timeline.entries.length,
            bundled_items: context.bundled_items,
            within_budget: context.within_budget,
            trace: { ...trace, omitted_entries: 0 },
        };
    }
    const bounded = k === undefined ? ranked : ranked.slice(0, k);
    const context = build_context_packet(bounded, budget, { query_terms: trace.intent.terms });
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

// The reply body of one space's recall, the same for a single-space and an all-spaces recall.
export const shape_recall = (result: recall_result, budget: number, full_records: boolean, k?: number, verbose = false) =>
    'timeline' in result ? shape_historical(result, budget, full_records, k, verbose) : shape_ranked(result, full_records, verbose);

// When callers omit k in compact mode, a missing k is not a default: strict keeps every admitted
// node before this reply is shaped. Limit retained results by the context budget;
// candidate scoring may still inspect the full set of admitted nodes.
export const recall_k = (token_budget: number): number => Math.min(32, Math.max(8, Math.ceil(token_budget / 64)));

export const rest_recall_k = (token_budget: number, requested?: number): number => {
    if (requested === undefined) return recall_k(token_budget);
    if (!Number.isFinite(requested) || !Number.isInteger(requested) || requested < 1) {
        throw new Error('k must be a positive integer');
    }
    return Math.min(32, requested);
};

// An all-spaces entry: the space's reply body, with the fields a ranked body lacks defaulted.
export const recall_entry = (space: { id: string; label: string }, body: ReturnType<typeof shape_recall>) => ({
    ...empty_recall(256),
    ...body,
    space: space.id,
    space_label: space.label,
    project_missing: false,
    item_count: body.items.length,
});

// Raw embedding vectors stay out of REST replies unless the caller explicitly opts in.
export const strip_vectors = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip_vectors);
    if (!value || typeof value !== 'object') return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (key === 'vectors') continue;
        out[key] = strip_vectors(item);
    }
    return out;
};
