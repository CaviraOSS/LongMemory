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
*  file  : src/core/recall/grounded_audit.test.ts
*  usage : checks grounds edges resolve through their exocortex node ref
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { create_exocortex_fact } from '../grounding/exocortex.js';
import { InMemoryWorldDB } from '../grounding/worlddb_adapter.js';
import { create_hydro_edge, create_hydro_node } from '../memory/durable_graph.js';
import { check_current_grounding, reconsolidate_memory } from '../memory/reconsolidation.js';
import { default_contract } from '../types/contract.js';
import { empty_facets } from '../types/facets.js';
import type { HydroEdge } from '../types/hydro_edge.js';
import type { HydroNode } from '../types/hydro_node.js';
import { default_node_state } from '../types/node_state.js';
import { manual_provenance } from '../types/provenance.js';
import { InMemoryRecallIndex } from './candidate_selection.js';
import { grounded_recall } from './grounded_recall.js';

const at = 1_790_000_000_000;
const fact = (ref: string) => create_exocortex_fact({
    ref,
    statement: 'The release build report is green.',
    source: { id: 'ci', kind: 'api', reliability: 0.9 },
    vector: [1, 0],
    observed_at: at,
    valid_from: at,
});
const node = (input: {
    id: string;
    zone: 'endocortex' | 'exocortex';
    worlddb_ref: string | null;
    text?: string;
}): HydroNode => {
    const text = input.text ?? 'The release build report is green.';
    return create_hydro_node({
        id: input.id,
        content: { raw: text, canonical: text.toLowerCase(), summary: text },
        facets: empty_facets(),
        world: { world_id: 'world:test', parent_world_id: null, zone: input.zone, scope_path: ['test'] },
        temporal: { valid_from: at, valid_to: null, observed_at: at, recorded_at: at, superseded_at: null },
        contract: default_contract(),
        grounding: { worlddb_ref: input.worlddb_ref, source_ids: [], grounding_score: 0.5 },
        state: default_node_state(),
        vectors: { semantic: [1, 0], type_vector: null, world_vector: null },
        provenance: manual_provenance('test', at),
    });
};
const edge = (from: string, to: string): HydroEdge => create_hydro_edge({
    from, to, type: 'grounds', confidence: 1, weight: 1,
    temporal: { valid_from: at, valid_to: null, observed_at: at, recorded_at: at },
    handler: { handler: 'grounds', params: {} },
    provenance: manual_provenance('test', at),
});
const query = { text: 'release build report', now: at };

test('grounded recall resolves a grounds edge through the exocortex target node ref', () => {
    const worlddb = new InMemoryWorldDB();
    worlddb.upsert(fact('fact:target'));
    const memory = node({ id: 'endo:1', zone: 'endocortex', worlddb_ref: 'fact:stale' });
    const external = node({ id: 'exo:1', zone: 'exocortex', worlddb_ref: 'fact:target' });
    const result = grounded_recall(query, {
        index: new InMemoryRecallIndex([memory]),
        worlddb,
        grounds_edges: [edge(memory.id, external.id)],
        get_node: (id) => id === external.id ? external : id === memory.id ? memory : undefined,
    });

    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].fact_ref, 'fact:target');
    assert.equal(result.trace.candidates[0].accepted, true);
    assert.equal(result.trace.candidates[0].fact_ref, 'fact:target');
});

test('grounded recall falls back to the edge target id when it is itself a fact ref', () => {
    const worlddb = new InMemoryWorldDB();
    worlddb.upsert(fact('fact:raw'));
    const memory = node({ id: 'endo:1', zone: 'endocortex', worlddb_ref: 'fact:stale' });
    const result = grounded_recall(query, {
        index: new InMemoryRecallIndex([memory]),
        worlddb,
        grounds_edges: [edge(memory.id, 'fact:raw')],
        get_node: () => undefined,
    });

    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].fact_ref, 'fact:raw');
});

test('grounded recall prefers the node grounding ref over a grounds edge target', () => {
    const worlddb = new InMemoryWorldDB();
    worlddb.upsert(fact('fact:node'));
    worlddb.upsert(fact('fact:target'));
    const memory = node({ id: 'endo:1', zone: 'endocortex', worlddb_ref: 'fact:node' });
    const external = node({ id: 'exo:1', zone: 'exocortex', worlddb_ref: 'fact:target' });
    const result = grounded_recall(query, {
        index: new InMemoryRecallIndex([memory]),
        worlddb,
        grounds_edges: [edge(memory.id, external.id)],
        get_node: () => external,
    });

    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].fact_ref, 'fact:node');
});

test('grounded recall rejects a grounds edge whose targets cannot resolve to a fact', () => {
    const worlddb = new InMemoryWorldDB();
    const memory = node({ id: 'endo:1', zone: 'endocortex', worlddb_ref: 'fact:stale' });
    const external = node({ id: 'exo:1', zone: 'exocortex', worlddb_ref: 'fact:missing' });
    const result = grounded_recall(query, {
        index: new InMemoryRecallIndex([memory]),
        worlddb,
        grounds_edges: [edge(memory.id, external.id)],
        get_node: () => external,
    });

    assert.equal(result.items.length, 0);
    assert.equal(result.trace.candidates[0].grounded, false);
    assert.equal(result.trace.candidates[0].accepted, false);
    assert.ok(result.trace.candidates[0].reasons.includes('not grounded to an external fact'));
});

test('reconsolidation checks grounding through the grounds edge target ref and raw fact ref', () => {
    const worlddb = new InMemoryWorldDB();
    worlddb.upsert(fact('fact:target'));
    worlddb.upsert(fact('fact:raw'));
    const memory = node({ id: 'endo:1', zone: 'endocortex', worlddb_ref: null });
    const external = node({ id: 'exo:1', zone: 'exocortex', worlddb_ref: 'fact:target' });

    const through_node = check_current_grounding(memory, {
        now: at,
        nodes: [memory, external],
        edges: [edge(memory.id, external.id)],
        worlddb,
    });
    assert.equal(through_node.grounded, true);
    assert.equal(through_node.fact_ref, 'fact:target');

    const view = reconsolidate_memory(memory, {
        now: at,
        nodes: [memory, external],
        edges: [edge(memory.id, external.id)],
        worlddb,
    });
    assert.equal(view.grounding.grounded, true);
    assert.equal(view.grounding.fact_ref, 'fact:target');
    assert.equal(view.recommended_mode, 'world_grounded');

    const raw = check_current_grounding(memory, {
        now: at,
        nodes: [memory],
        edges: [edge(memory.id, 'fact:raw')],
        worlddb,
    });
    assert.equal(raw.grounded, true);
    assert.equal(raw.fact_ref, 'fact:raw');

    const missing = check_current_grounding(memory, {
        now: at,
        nodes: [memory],
        edges: [edge(memory.id, 'exo:missing')],
        worlddb,
    });
    assert.equal(missing.grounded, false);
    assert.equal(missing.fact_ref, 'exo:missing');
});

test('grounded recall clamps negative and fractional k limits', () => {
    const worlddb = new InMemoryWorldDB();
    worlddb.upsert(fact('fact:one'));
    worlddb.upsert(fact('fact:two'));
    const first = node({ id: 'endo:1', zone: 'endocortex', worlddb_ref: 'fact:one' });
    const second = node({ id: 'endo:2', zone: 'endocortex', worlddb_ref: 'fact:two' });
    const deps = { index: new InMemoryRecallIndex([first, second]), worlddb };

    const negative = grounded_recall({ ...query, k: -1 }, deps);
    assert.equal(negative.items.length, 0);
    assert.equal(negative.trace.grounded_accepted, 0);
    const zero = grounded_recall({ ...query, k: 0 }, deps);
    assert.equal(zero.items.length, 0);
    const fractional = grounded_recall({ ...query, k: 1.9 }, deps);
    assert.equal(fractional.items.length, 1);
    const all = grounded_recall(query, deps);
    assert.equal(all.items.length, 2);
});
