/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/core/worlds/recursive_world.test.ts
*  usage : checks that world checkpoints roll back worlds and their hash digests
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { WorldGraph } from './recursive_world.js';

test('rolling back changes to two sibling worlds leaves every world hash reproducible', () => {
    const graph = new WorldGraph({ now: Date.UTC(2026, 0, 1) });
    const root = graph.create_world({ name: 'Memory' });
    const left = graph.create_child_world(root.id, { name: 'Left' });
    const right = graph.create_child_world(root.id, { name: 'Right' });
    graph.add_node_to_world(left.id, 'node-before');
    const hashes_before = new Map(graph.world_list().map((world) => [world.id, world.content_hash]));

    const checkpoint = graph.checkpoint();
    graph.add_node_to_world(left.id, 'node-rolled-back-left');
    graph.add_node_to_world(right.id, 'node-rolled-back-right');
    graph.rollback(checkpoint);

    for (const [id, hash] of hashes_before) {
        assert.equal(graph.get_world(id)?.content_hash, hash, `world ${id} kept a hash from the rolled-back changes`);
        // Recomputing reads the node, edge and child digests, so a stale digest shows up here.
        assert.equal(graph.recompute_world_hash(id), hash, `world ${id} has a digest that does not match its restored state`);
    }
});
