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
*  file  : src/core/recall/associative_recall_audit.test.ts
*  usage : checks reranked scores stay ordered past the rerank window
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { create_hydro_edge, create_hydro_node } from '../memory/durable_graph.js';
import { default_contract } from '../types/contract.js';
import { empty_facets } from '../types/facets.js';
import type { HydroNode } from '../types/hydro_node.js';
import { default_node_state } from '../types/node_state.js';
import { manual_provenance } from '../types/provenance.js';
import { associative_recall, default_associative_policy } from './associative_recall.js';
import { InMemoryRecallIndex } from './candidate_selection.js';

const at = 1_790_000_000_000;
const make_node = (index: number, speaker: string): HydroNode => {
    const id = `node:${String(index).padStart(2, '0')}`;
    const text = 'Deployment report needs review.';
    return create_hydro_node({
        id,
        content: { raw: text, canonical: text.toLowerCase(), summary: text },
        facets: empty_facets(),
        world: { world_id: 'world:test', parent_world_id: null, zone: 'endocortex', scope_path: ['test'] },
        temporal: { valid_from: at, observed_at: at, recorded_at: at, valid_to: null, superseded_at: null },
        contract: default_contract(),
        grounding: { worlddb_ref: null, source_ids: [], grounding_score: 0 },
        state: default_node_state(),
        vectors: { semantic: null, type_vector: null, world_vector: null },
        provenance: manual_provenance('test', at),
        metadata: { user_id: 'user', speaker },
    });
};

const nodes = [
    ...Array.from({ length: 50 }, (_, index) => make_node(index, 'bob')),
    ...Array.from({ length: 5 }, (_, index) => make_node(50 + index, 'user')),
];

test('non-aggregate rerank sorts the full list after adjusting the head', () => {
    const policy = default_associative_policy();
    // Strong attribution penalty lowers every reranked head item below the untouched tail.
    policy.evidence.attribution = 0.6;
    const result = associative_recall(
        { text: 'I need deployment report', now: at, k: 55, vector: null },
        { index: new InMemoryRecallIndex(nodes), edges: [] },
        policy,
    );

    assert.equal(result.items.length, 55);
    assert.equal(result.trace.evidence_rerank?.aggregate, false);
    for (let index = 1; index < result.items.length; index++) {
        assert.ok(
            result.items[index - 1].score >= result.items[index].score,
            `item ${index} outranks item ${index - 1} after rerank`,
        );
    }
    const top = result.items.slice(0, 5);
    assert.ok(top.every((item) => item.node.metadata.speaker === 'user'), 'all boosted tail items must move ahead of penalized head items');
    assert.ok(top.every((item) => item.node.id.localeCompare('node:49') > 0));
});

test('aggregate evidence queries keep their dedicated evidence ordering', () => {
    const result = associative_recall(
        { text: 'list deployment report', now: at, k: 55, vector: null },
        { index: new InMemoryRecallIndex(nodes), edges: [] },
    );

    assert.equal(result.items.length, 55);
    assert.equal(result.trace.evidence_rerank?.aggregate, true);
    assert.equal(result.items.filter((item) => item.node.metadata.speaker === 'user').length, 5);
});

test('current superseding memories are promoted after final sorting and survive truncation', () => {
    const claim = (object: string) => ({
        kind: 'fact' as const,
        statement: `Deployment is in ${object} mode.`,
        subject: 'user',
        predicate: 'uses',
        object: `${object} mode`,
        topic: 'deployment-setting',
    });
    const build = (id: string, status: HydroNode['state']['status'], semantic: number[], object: string) => create_hydro_node({
        id,
        content: {
            raw: 'Deployment is in dark mode.',
            canonical: 'deployment is in dark mode.',
            summary: 'Deployment is in dark mode.',
            claims: [claim(object)],
        },
        facets: empty_facets(),
        world: { world_id: 'world:test', parent_world_id: null, zone: 'endocortex', scope_path: ['test'] },
        temporal: { valid_from: at, observed_at: at, recorded_at: at, valid_to: null, superseded_at: null },
        contract: default_contract(),
        grounding: { worlddb_ref: null, source_ids: [], grounding_score: 0 },
        state: { ...default_node_state(), status },
        vectors: { semantic, type_vector: null, world_vector: null },
        provenance: manual_provenance('test', at),
        metadata: { user_id: 'user', speaker: 'bob' },
    });
    const previous = build('node:previous', 'superseded', [1, 0], 'light');
    const replacement = build('node:replacement', 'active', [0, 1], 'dark');
    const supersedes = create_hydro_edge({
        from: replacement.id,
        to: previous.id,
        type: 'supersedes',
        confidence: 1,
        weight: 1,
        temporal: { valid_from: at, valid_to: null, observed_at: at, recorded_at: at },
        handler: { handler: 'supersedes', params: {} },
        provenance: manual_provenance('test', at),
    });
    const policy = default_associative_policy();
    policy.weights.status_penalty = 0;
    policy.flags.evidence_rerank = false;
    const result = associative_recall(
        { text: 'current deployment dark', now: at, k: 1, vector: [1, 0] },
        { index: new InMemoryRecallIndex([previous, replacement]), edges: [], supersedes_edges: [supersedes] },
        policy,
    );

    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].node.id, 'node:replacement');
});
