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
 *  file  : src/core/recall/strict_recall.ts
 *  usage : implements the LongMemory strict recall component
 */


import type { HydroNode } from '../types/hydro_node.js';
import type { GateContext } from '../types/recall_mode.js';
import { build_context_packet, type ContextPacket } from './context_builder.js';
import { can_use_in_strict_recall } from './mode_gates.js';
import { plan_strict_recall, type RecallDeps, type RecallQuery } from './recall_planner.js';
import {
    default_strict_scoring_weights,
    score_candidate,
    type ScoredCandidate,
    type StrictScoringWeights,
} from './scoring.js';
import type { CandidateTraceEntry, ExplainTrace } from './explain_trace.js';
import { recall_vector, strict_recall_tokens } from './recall_text.js';

const day_ms = 86_400_000;

function clamp01(value: number): number {
    return Math.min(1, Math.max(0, value));
}

function score_upper_bound(
    node: HydroNode,
    at: number,
    weights: StrictScoringWeights,
    options: {
        has_query_vector: boolean;
        vector_length: number | null;
        query_term_count: number;
        entity_count: number;
        pressure: number;
        has_sketch_relevance: boolean;
    },
): number {
    let upper = 0;
    const range = (weight: number, low: number, high: number): void => {
        upper += weight >= 0 ? weight * high : weight * low;
    };
    const vector = node.vectors.semantic;
    if (options.has_query_vector && vector && (options.vector_length === null || vector.length === options.vector_length)) {
        range(weights.vector, 0, 1);
    }
    if (options.query_term_count === 0) range(weights.lexical, 0.5, 0.5);
    else range(weights.lexical, 0, 1);
    if (options.entity_count === 0) range(weights.entity, 0.5, 0.5);
    else range(weights.entity, 0, 1);
    const age_days = Math.max(0, (at - node.temporal.observed_at) / day_ms);
    upper += weights.temporal * clamp01(Math.exp(-age_days / 90));
    upper += weights.confidence * clamp01(node.state.confidence);
    upper += weights.grounding * clamp01(node.grounding.grounding_score);
    range(weights.provenance, 0, 1);
    upper += weights.utility * clamp01(node.state.salience);
    upper -= weights.contradiction * clamp01(options.pressure);
    upper -= weights.staleness * clamp01(age_days / 365);
    if (options.has_sketch_relevance) upper += 0.2;
    return upper;
}

export type StrictRecallOptions = {
    weights?: StrictScoringWeights;
};

export type StrictRecallResult = {
    items: ScoredCandidate[];
    context: ContextPacket;
    trace: ExplainTrace;
};

export function strict_recall(
    query: RecallQuery,
    deps: RecallDeps,
    options: StrictRecallOptions = {},
): StrictRecallResult {
    const at = query.at ?? query.now;
    const weights = options.weights ?? default_strict_scoring_weights;


    const plan = plan_strict_recall(query, deps);


    const retrieved = deps.index.iterate_active_nodes?.(plan.world_ids) ?? deps.index.active_nodes(plan.world_ids);

    const query_vector = query.vector !== undefined ? query.vector : deps.embed_query?.(query.text) ?? null;
    const prepared_query_vector = recall_vector(query_vector);
    const resolved_entity_terms = plan.resolved_entities.map((entity) => strict_recall_tokens(entity));
    const limit = query.k == null ? null : Math.max(0, query.k);

    let retrieved_count = 0;
    let accepted_count = 0;
    const trace_candidates: CandidateTraceEntry[] = [];
    const ranked_entries: Array<{ candidate: ScoredCandidate; order: number }> = [];
    for (const node of retrieved) {
        retrieved_count++;
        const gate_ctx: GateContext = {
            now: at,
            grounding_score: node.grounding.grounding_score,
            unresolved_contradiction: deps.unresolved_contradiction?.(node.id) ?? false,
            thresholds: query.min_confidence != null ? { min_confidence: query.min_confidence } : undefined,
            permission_context: query.permission_context,
        };
        const gate = can_use_in_strict_recall(node, gate_ctx);
        if (!gate.allowed) {
            trace_candidates.push({
                id: node.id,
                accepted: false,
                label: gate.label,
                score: null,
                reasons: gate.reasons,
                included: false,
            });
            continue;
        }
        accepted_count++;
        if (limit === 0) continue;

        const pressure = deps.contradiction_pressure_of?.(node.id) ?? 0;
        if (limit !== null && ranked_entries.length >= limit) {
            const last = ranked_entries.at(-1);
            if (last && score_upper_bound(node, at, weights, {
                has_query_vector: query_vector !== null && query_vector !== undefined,
                vector_length: prepared_query_vector?.values.length ?? null,
                query_term_count: plan.intent.terms.length,
                entity_count: resolved_entity_terms.length,
                pressure,
                has_sketch_relevance: deps.sketch_relevance_of !== undefined,
            }) <= last.candidate.score) continue;
        }

        const base = score_candidate(
            node,
            {
                at,
                query_terms: plan.intent.terms,
                query_vector: query_vector,
                resolved_entities: plan.resolved_entities,
                contradiction_pressure: pressure,
                prepared_query_vector,
                resolved_entity_terms,
            },
            weights,
        );
        const sketch_boost = Math.min(
            0.2,
            Math.max(0, deps.sketch_relevance_of?.(node, plan.intent.terms) ?? 0),
        );
        const score = base.score + sketch_boost;
        const node_index = accepted_count - 1;
        const last = ranked_entries.at(-1);
        if (limit !== null && ranked_entries.length >= limit && last && score <= last.candidate.score) continue;
        const candidate: ScoredCandidate = {
            node,
            score,
            breakdown: { ...base, sketch_boost, score },
        };
        if (limit === null) {
            ranked_entries.push({ candidate, order: node_index });
            continue;
        }
        let low = 0;
        let high = ranked_entries.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            const current = ranked_entries[middle];
            if (score > current.candidate.score || (score === current.candidate.score && node_index < current.order)) high = middle;
            else low = middle + 1;
        }
        ranked_entries.splice(low, 0, { candidate, order: node_index });
        if (ranked_entries.length > limit) ranked_entries.pop();
    }
    if (limit === null) ranked_entries.sort((left, right) => right.candidate.score - left.candidate.score || left.order - right.order);
    const items = ranked_entries.map((entry) => entry.candidate);


    const context = build_context_packet(items, query.token_budget ?? Number.POSITIVE_INFINITY);
    const included_ids = new Set(context.items.map((n) => n.id));

    for (const candidate of items) {
        trace_candidates.push({
            id: candidate.node.id,
            accepted: true,
            label: 'active',
            score: candidate.score,
            reasons: [],
            included: included_ids.has(candidate.node.id),
        });
    }


    const trace: ExplainTrace = {
        query: query.text,
        at,
        intent: plan.intent,
        resolved_entities: plan.resolved_entities,
        selected_worlds: plan.world_ids,
        retrieved: retrieved_count,
        accepted: accepted_count,
        rejected: retrieved_count - accepted_count,
        candidates: trace_candidates,
        context_tokens: context.tokens_used,
        budget: context.budget,
        cold_scans: deps.index.cold_scans,
    };

    return { items, context, trace };
}
