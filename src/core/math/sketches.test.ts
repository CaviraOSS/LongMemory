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
*  file  : src/core/math/sketches.test.ts
*  usage : checks that sketch checkpoints roll back exactly what changed after them
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { MemorySketches } from './sketches.js';

const observe = (sketches: MemorySketches, key: string, vector: number[]) => {
    sketches.add('entities', key);
    sketches.update_world('world-a', vector);
    sketches.update_drift(key, vector);
};

test('rolling back nested sketch checkpoints restores the state before the outer one', () => {
    const sketches = new MemorySketches({ vector_dimension: 3 });
    observe(sketches, 'kept', [1, 0, 0]);
    const before = sketches.serialize();

    const outer = sketches.checkpoint();
    const failed_inner = sketches.checkpoint();
    observe(sketches, 'kept', [0, 1, 0]);
    observe(sketches, 'new', [0, 0, 1]);
    sketches.rollback(failed_inner);
    const committed_inner = sketches.checkpoint();
    observe(sketches, 'kept', [0, 1, 1]);
    sketches.commit(committed_inner);
    sketches.rollback(outer);

    assert.equal(sketches.serialize(), before, 'a rolled-back transaction left sketch statistics behind');
});

test('rolling back an inner sketch checkpoint keeps what the outer one changed before it', () => {
    const sketches = new MemorySketches({ vector_dimension: 3 });
    const outer = sketches.checkpoint();
    observe(sketches, 'kept', [1, 0, 0]);
    const after_outer_write = sketches.serialize();
    const inner = sketches.checkpoint();
    observe(sketches, 'kept', [0, 1, 0]);
    sketches.rollback(inner);
    assert.equal(sketches.serialize(), after_outer_write, 'the inner rollback reverted more than its own changes');
    sketches.commit(outer);
});

test('drift vectors round-trip through the compact serialization and legacy arrays still load', () => {
    const sketches = new MemorySketches({ vector_dimension: 4 });
    observe(sketches, 'entity', [0.5, -0.25, 0.125, 0.75]);

    const restored = MemorySketches.deserialize(sketches.serialize());
    assert.deepEqual(restored.drift_tracker('entity')?.vector, sketches.drift_tracker('entity')?.vector);
    assert.equal(restored.serialize(), sketches.serialize(), 're-serializing a restored snapshot must be stable');

    const legacy = sketches.snapshot();
    legacy.drift = Object.fromEntries(Object.entries(legacy.drift).map(([id, item]) => [id, { ...item, vector: [...item.vector] }]));
    const from_snapshot = MemorySketches.deserialize(legacy);
    assert.deepEqual(from_snapshot.drift_tracker('entity')?.vector, sketches.drift_tracker('entity')?.vector);
});
