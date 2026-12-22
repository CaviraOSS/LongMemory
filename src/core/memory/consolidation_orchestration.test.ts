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
*  file  : src/core/memory/consolidation_orchestration.test.ts
*  usage : regression tests for consolidated memory orchestration
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMemory } from '../create_memory.js';
import type { Contract, SourcePermission } from '../types/contract.js';
import { default_contract } from '../types/contract.js';
import { empty_facets } from '../types/facets.js';
import type { HydroNode } from '../types/hydro_node.js';
import { default_node_state } from '../types/node_state.js';
import type { Provenance } from '../types/provenance.js';
import { manual_provenance } from '../types/provenance.js';
import { SqliteStore } from '../../stores/sqlite/sqlite_store.js';
import { consolidate_memories } from './consolidation.js';
import { create_hydro_node } from './durable_graph.js';

const at = 1_790_000_000_000;
const text = 'We reviewed the quarterly metrics.';

const temp_db = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-consolidation-'));
    return { db_path: join(directory, 'memory.db'), remove: () => rmSync(directory, { recursive: true, force: true }) };
};

const team_permission = (team_ids: string[]): SourcePermission => ({
    scope: 'team', user_ids: [], team_ids, project_ids: [], source_id: null,
});

const fixture_node = (id: string, overrides: Partial<HydroNode> = {}): HydroNode => create_hydro_node({
    id,
    content: { raw: text, canonical: text.toLowerCase(), summary: text },
    facets: { ...empty_facets(), episodic: { value: text, weight: 0.8 } },
    world: { world_id: 'world:test', parent_world_id: null, zone: 'endocortex', scope_path: ['test'] },
    temporal: { valid_from: 1_000, valid_to: null, observed_at: 1_000, recorded_at: 1_000, superseded_at: null },
    contract: default_contract(),
    grounding: { worlddb_ref: null, source_ids: [], grounding_score: 0 },
    state: default_node_state(),
    vectors: { semantic: null, type_vector: null, world_vector: null },
    provenance: manual_provenance('test', 1_000),
    ...overrides,
});

test('LM-45 consolidation derives stable identity, provenance, permissions, and derived_from edges', () => {
    const older_provenance: Provenance = {
        created_by: 'feed-a',
        extraction_method: 'import',
        source_trace: [{ source_id: 'feed-a:1', ref: 'raw-1', at: 900 }],
    };
    const newer_provenance: Provenance = {
        created_by: 'feed-b',
        extraction_method: 'import',
        source_trace: [{ source_id: 'feed-b:2', ref: 'raw-2', at: 1_900 }],
    };
    const sources = [
        fixture_node('source:1', {
            temporal: { valid_from: 1_000, valid_to: null, observed_at: 1_000, recorded_at: 1_000, superseded_at: null },
            world: { world_id: 'world:old', parent_world_id: null, zone: 'endocortex', scope_path: ['old'] },
            contract: {
                ...default_contract(),
                privacy_level: 'private',
                use_for_reasoning: true,
                use_for_emotional_context: false,
                use_for_associative_recall: true,
                max_valid_duration: 60_000,
                source_permission: team_permission(['t1', 't2']),
            },
            vectors: { semantic: [1, 0], type_vector: null, world_vector: [1, 1] },
            provenance: older_provenance,
        }),
        fixture_node('source:2', {
            temporal: { valid_from: 1_500, valid_to: null, observed_at: 2_000, recorded_at: 2_000, superseded_at: null },
            world: { world_id: 'world:new', parent_world_id: null, zone: 'endocortex', scope_path: ['new'] },
            contract: {
                ...default_contract(),
                privacy_level: 'sensitive',
                use_for_reasoning: false,
                use_for_emotional_context: true,
                use_for_associative_recall: true,
                expires_if_unconfirmed: true,
                max_valid_duration: 120_000,
                source_permission: team_permission(['t2', 't3']),
            },
            vectors: { semantic: [0, 1], type_vector: null, world_vector: [2, 2] },
            provenance: newer_provenance,
        }),
    ];

    const result = consolidate_memories(sources, { now: 5_000 });
    assert.equal(result.source_count, 2);
    assert.equal(result.patterns.length, 1);
    assert.equal(result.patterns[0].kind, 'semantic');
    assert.equal(result.memories.length, 1);
    assert.equal(result.edges.length, 2);

    const [memory] = result.memories;
    const pattern = result.patterns[0];
    assert.equal(memory.content.raw, `Stable semantic memory: ${text}`);
    assert.equal(memory.facets.semantic?.value, text);
    assert.equal(memory.world.world_id, 'world:new', 'derived memory belongs to the newest observed source world');
    assert.equal(memory.temporal.valid_from, 1_500);
    assert.equal(memory.temporal.valid_to, null);
    assert.equal(memory.temporal.observed_at, 2_000);
    assert.equal(memory.temporal.recorded_at, 5_000);
    assert.equal(memory.temporal.superseded_at, null);
    assert.equal(memory.state.status, 'active');
    assert.equal(memory.state.confidence, Math.min(1, pattern.signals.confidence + 0.1));
    assert.equal(memory.state.salience, Math.min(1, pattern.signals.salience + 0.1));
    assert.deepEqual(memory.vectors.semantic, [0.5, 0.5]);
    assert.deepEqual(memory.vectors.world_vector, [2, 2]);

    assert.equal(memory.contract.privacy_level, 'sensitive');
    assert.deepEqual(memory.contract.source_permission, team_permission(['t2']));
    assert.equal(memory.contract.use_for_reasoning, false, 'every source must allow reasoning');
    assert.equal(memory.contract.use_for_emotional_context, true, 'any source may contribute emotional context');
    assert.equal(memory.contract.use_for_associative_recall, true);
    assert.equal(memory.contract.expires_if_unconfirmed, true);
    assert.equal(memory.contract.requires_grounding, false);
    assert.equal(memory.contract.max_valid_duration, 60_000);
    assert.equal(memory.contract.source_required, true);

    assert.equal(memory.provenance.created_by, 'consolidation');
    assert.equal(memory.provenance.extraction_method, 'heuristic');
    assert.deepEqual(memory.provenance.source_trace, [
        ...older_provenance.source_trace,
        { source_id: sources[0].id, ref: sources[0].content_hash, at: sources[0].temporal.recorded_at },
        ...newer_provenance.source_trace,
        { source_id: sources[1].id, ref: sources[1].content_hash, at: sources[1].temporal.recorded_at },
    ]);

    assert.deepEqual(result.edges.map((edge) => [edge.type, edge.from, edge.to]), [
        ['derived_from', memory.id, sources[0].id],
        ['derived_from', memory.id, sources[1].id],
    ]);
    for (const edge of result.edges) {
        assert.deepEqual(edge.provenance, memory.provenance);
        assert.equal(edge.temporal.valid_from, 5_000);
        assert.equal(edge.temporal.recorded_at, 5_000);
    }

    const later = consolidate_memories(sources, { now: 9_000 });
    assert.equal(later.memories[0].id, memory.id, 'derived node identity must not depend on the clock');
    assert.deepEqual(later.edges.map((edge) => edge.id), result.edges.map((edge) => edge.id));

    const overridden = consolidate_memories(sources, {
        now: 5_000,
        contract: { privacy_level: 'secret', source_permission: null, use_for_reasoning: true },
    });
    assert.equal(overridden.memories[0].contract.privacy_level, 'secret');
    assert.equal(overridden.memories[0].contract.source_permission, null);
    assert.equal(overridden.memories[0].contract.use_for_reasoning, true);

    const mixed_scope = consolidate_memories([
        fixture_node('mixed:a', { contract: { ...default_contract(), source_permission: team_permission(['t1']) } }),
        fixture_node('mixed:b', {
            contract: {
                ...default_contract(),
                privacy_level: 'secret',
                source_permission: { scope: 'user_only', user_ids: ['u1'], team_ids: [], project_ids: [], source_id: null },
            },
        }),
    ], { now: 5_000 });
    assert.equal(mixed_scope.memories[0].contract.privacy_level, 'secret');
    assert.deepEqual(mixed_scope.memories[0].contract.source_permission, {
        scope: 'user_only', user_ids: [], team_ids: [], project_ids: [], source_id: null,
    }, 'mixed access scopes derive to a fail-closed permission');

    const skipped_low = consolidate_memories(sources, { now: 5_000, threshold: 10 });
    assert.equal(skipped_low.memories.length, 0);
    assert.match(skipped_low.skipped[0]?.reason ?? '', /below threshold/);

    const deduped_node = consolidate_memories(sources, { now: 6_000, existing_node_ids: [memory.id] });
    assert.equal(deduped_node.memories.length, 0);
    assert.equal(deduped_node.skipped[0]?.reason, 'derived memory already exists');
    const predicate_node = consolidate_memories(sources, { now: 6_000, node_exists: (id) => id === memory.id });
    assert.equal(predicate_node.memories.length, 0);

    const deduped_edge = consolidate_memories(sources, { now: 6_000, existing_edge_ids: [result.edges[0].id] });
    assert.equal(deduped_edge.memories.length, 1);
    assert.deepEqual(deduped_edge.edges.map((edge) => edge.id), [result.edges[1].id]);
    const predicate_edge = consolidate_memories(sources, { now: 6_000, edge_exists: (id) => id === result.edges[0].id });
    assert.equal(predicate_edge.memories.length, 1);
    assert.deepEqual(predicate_edge.edges.map((edge) => edge.id), [result.edges[1].id]);
});

test('LM-45 stale sources supersede the derived semantic memory only when every source is stale', () => {
    const active = fixture_node('stale:active', {
        temporal: { valid_from: 1_000, valid_to: 10_000, observed_at: 1_000, recorded_at: 1_000, superseded_at: null },
    });
    const superseded = fixture_node('stale:superseded', {
        state: { ...default_node_state(), status: 'superseded' },
        temporal: { valid_from: 1_000, valid_to: 2_000, observed_at: 1_000, recorded_at: 1_000, superseded_at: 2_000 },
    });
    const expired = fixture_node('stale:expired', {
        temporal: { valid_from: 1_000, valid_to: 3_000, observed_at: 1_000, recorded_at: 1_000, superseded_at: null },
    });

    const mixed = consolidate_memories([active, superseded], { now: 5_000 });
    assert.equal(mixed.memories.length, 1);
    assert.equal(mixed.memories[0].state.status, 'active');
    assert.equal(mixed.memories[0].temporal.valid_to, null);
    assert.equal(mixed.memories[0].temporal.superseded_at, null);

    const stale = consolidate_memories([superseded, expired], { now: 5_000 });
    assert.equal(stale.memories.length, 1);
    assert.equal(stale.memories[0].state.status, 'superseded');
    assert.equal(stale.memories[0].temporal.valid_to, 5_000);
    assert.equal(stale.memories[0].temporal.superseded_at, 5_000);
    assert.equal(stale.memories[0].temporal.recorded_at, 5_000);
    assert.equal(stale.edges.length, 2, 'stale sources still retain derived_from provenance edges');
});

test('LM-45 auto-consolidation assigns world membership, placement, edges, permissions, and reloads them', async () => {
    const { db_path, remove } = temp_db();
    try {
        let clock = 1_000;
        const memory = createMemory({ store: 'sqlite', db_path, enable_consolidation: true, now: () => clock, user_id: 'u1' });
        const first = await memory.ingest({
            id: 'consolidate:beta', user_id: 'u1', world: 'beta', text,
            at: 3_000, observed_at: 3_000,
            contract: {
                privacy_level: 'private',
                source_permission: team_permission(['team-a', 'team-b']),
                use_for_emotional_context: false,
            },
        });
        const second = await memory.ingest({
            id: 'consolidate:alpha', user_id: 'u1', world: 'alpha', text,
            at: 4_000, observed_at: 2_000,
            contract: {
                privacy_level: 'sensitive',
                source_permission: team_permission(['team-b', 'team-c']),
                use_for_emotional_context: true,
            } as Partial<Contract>,
        });
        assert.equal(first.diff.consolidated_node_ids.length, 0);
        assert.equal(second.diff.consolidated_node_ids.length, 1);
        const derived_id = second.diff.consolidated_node_ids[0];
        const beta_id = first.node.world.world_id;
        const alpha_id = second.node.world.world_id;
        assert.notEqual(beta_id, alpha_id);

        const derived = (await memory.explain(derived_id)).node;
        assert.ok(derived);
        assert.equal(derived.world.world_id, beta_id, 'derived memory stays in the newest observed source world');
        assert.equal(derived.temporal.recorded_at, 4_000);
        assert.equal(derived.contract.privacy_level, 'sensitive');
        assert.deepEqual(derived.contract.source_permission, team_permission(['team-b']));
        assert.equal(derived.contract.use_for_emotional_context, true);
        assert.equal(derived.provenance.created_by, 'consolidation');
        for (const source of [first.node, second.node]) {
            assert.ok(derived.provenance.source_trace.some((entry) =>
                entry.source_id === source.id && entry.ref === source.content_hash && entry.at === source.temporal.recorded_at));
        }
        assert.ok(second.diff.world_ids.includes(beta_id));
        assert.ok(second.diff.world_ids.includes(alpha_id));

        const derived_edges = (await memory.explain(derived_id)).outgoing_edges
            .filter((edge) => edge.type === 'derived_from').map((edge) => edge.to).sort();
        assert.deepEqual(derived_edges, [first.node.id, second.node.id].sort());
        assert.ok(second.diff.created_edge_ids.includes(
            (await memory.explain(derived_id)).outgoing_edges.find((edge) => edge.type === 'derived_from')!.id,
        ));

        assert.ok((await memory.getWorld(beta_id))?.node_refs.includes(derived_id));
        assert.equal((await memory.getWorld(alpha_id))?.node_refs.includes(derived_id), false);
        assert.ok((await memory.getWorld(beta_id))?.edge_refs.length);
        assert.equal((await memory.getWorld(alpha_id))?.edge_refs.length, 0);
        await memory.close();

        const reader = new SqliteStore(db_path, { readonly: true, file_must_exist: true, user_id: 'u1' });
        const derived_placement = reader.load_placements().filter((placement) => placement.node_id === derived_id);
        reader.close();
        assert.deepEqual(derived_placement, [{ node_id: derived_id, from_world_id: null, to_world_id: beta_id, at: 4_000 }]);

        clock = 9_000;
        const reopened = createMemory({ store: 'sqlite', db_path, enable_consolidation: true, now: () => clock, user_id: 'u1' });
        try {
            const reloaded = (await reopened.explain(derived_id)).node;
            assert.equal(reloaded?.world.world_id, beta_id);
            assert.equal(reloaded?.provenance.created_by, 'consolidation');
            assert.deepEqual(reloaded?.contract.source_permission, team_permission(['team-b']));
            assert.ok((await reopened.getWorld(beta_id))?.node_refs.includes(derived_id));
            assert.equal((await reopened.getWorld(alpha_id))?.node_refs.includes(derived_id), false);
            const reloaded_edges = (await reopened.explain(derived_id)).outgoing_edges
                .filter((edge) => edge.type === 'derived_from').map((edge) => edge.to).sort();
            assert.deepEqual(reloaded_edges, [first.node.id, second.node.id].sort());
            assert.ok((await reopened.getWorld(beta_id))?.edge_refs.length);

            const unrelated = await reopened.ingest({
                id: 'consolidate:other', user_id: 'u1', world: 'beta',
                text: 'The weather changed this afternoon.', at: 9_000, observed_at: 9_000,
            });
            assert.equal(unrelated.diff.consolidated_node_ids.length, 0, 'unrelated ingest must not duplicate derived memories');
            assert.ok((await reopened.explain(derived_id)).node);
        } finally {
            await reopened.close();
        }
    } finally {
        remove();
    }
});
