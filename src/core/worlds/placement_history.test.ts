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
*  file  : src/core/worlds/placement_history.test.ts
*  usage : checks injected clocks and placement history round trips
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { EntityResolver } from '../resolver/entity_resolver.js';
import { WorldGraph } from './recursive_world.js';

test('WorldGraph mutations use the injected clock and keep placement history verbatim', () => {
    let current = 1_000;
    const graph = new WorldGraph({ now: () => current, dim: 4 });
    const root = graph.create_world({ name: 'Memory', zone: 'mixed' });
    assert.equal(root.created_at, 1_000);
    const first = graph.create_child_world(root.id, { name: 'First', zone: 'endocortex' });
    const second = graph.create_child_world(root.id, { name: 'Second', zone: 'endocortex' });

    current = 2_000;
    graph.add_node_to_world(first.id, 'node:1');
    assert.deepEqual(graph.placement_history_for('node:1'), [
        { node_id: 'node:1', from_world_id: null, to_world_id: first.id, at: 2_000 },
    ]);

    current = 3_000;
    graph.add_node_to_world(first.id, 'node:1');
    assert.equal(graph.placement_history_for('node:1').length, 1, 'same-primary add must not fabricate history');

    current = 4_000;
    const moved = graph.move_node_between_worlds('node:1', first.id, second.id);
    assert.equal(moved.at, 4_000);
    assert.equal(graph.primary_world_of('node:1'), second.id);
    assert.equal(graph.get_world(first.id)?.node_refs.includes('node:1'), false);
    assert.equal(graph.get_world(second.id)?.node_refs.includes('node:1'), true);

    graph.add_node_to_world(first.id, 'node:2');
    const explicit = graph.move_node_between_worlds('node:2', first.id, second.id, { at: 7_500 });
    assert.equal(explicit.at, 7_500);
    current = 9_000;
    assert.equal(graph.move_node_between_worlds('node:2', second.id, first.id).at, 9_000);

    const restored = new WorldGraph({ now: () => 99_000, dim: 4 });
    restored.restore(graph.snapshot());
    assert.deepEqual(restored.placement_history_list(), graph.placement_history_list());
    assert.equal(restored.primary_world_of('node:1'), second.id);
    assert.equal(restored.primary_world_of('node:2'), first.id);
    assert.deepEqual(restored.get_world(first.id)?.node_refs, graph.get_world(first.id)?.node_refs);
    assert.deepEqual(restored.get_world(second.id)?.node_refs, graph.get_world(second.id)?.node_refs);
});

test('EntityResolver timestamps aliases and drift from the injected clock', () => {
    let current = 1_000;
    const resolver = new EntityResolver({ now: () => current });
    const created = resolver.add_entity({ name: 'Alice', type: 'person' });
    assert.equal(created.created_at, 1_000);
    assert.equal(created.updated_at, 1_000);

    current = 2_000;
    const resolved = resolver.resolve({ name: 'Alice', world_id: 'world:one' });
    assert.equal(resolved.action, 'resolved');
    assert.equal(resolved.entity.updated_at, 2_000);

    current = 3_000;
    resolver.add_alias(created.id, 'Ali');
    assert.equal(created.updated_at, 3_000);
    assert.equal(resolver.add_alias(created.id, 'Alicia', 8_000).updated_at, 8_000);

    current = 5_000;
    const bob = resolver.add_entity({ name: 'Bob', context: ['alpha'] });
    current = 6_000;
    const drifted = resolver.record_semantic_drift(bob, { context: ['beta'] });
    assert.equal(drifted.drift.drifted, true);
    assert.equal(drifted.drift.drift_score >= 0.5, true);
    assert.equal(drifted.drift && bob.drift_history[0]?.at, 6_000);
    assert.equal(drifted.edge?.temporal.observed_at, 6_000);
    assert.equal(bob.drift_history[0]?.at, 6_000);

    current = 10_000;
    const carol = resolver.add_entity({ name: 'Carol', type: 'person' });
    const dave = resolver.add_entity({ name: 'Dave', type: 'person' });
    const same = resolver.create_same_as_edge(carol, dave);
    assert.equal(same.temporal.observed_at, 10_000);
});
