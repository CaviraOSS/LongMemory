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
*  file  : src/core/engine/audit_batch1.test.ts
*  usage : regression tests for Batch 1 correctness and data-integrity fixes
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { public_permission } from '../connectors/permission.js';
import type { HydrographImportPlan, planned_edge, planned_node } from '../connectors/source_event.js';
import { createMemory } from '../create_memory.js';
import { create_hydro_node } from '../memory/durable_graph.js';
import { consolidate_memories } from '../memory/consolidation.js';
import type { Contract } from '../types/contract.js';
import { default_contract } from '../types/contract.js';
import { empty_facets } from '../types/facets.js';
import type { HydroNode } from '../types/hydro_node.js';
import { default_node_state } from '../types/node_state.js';
import { manual_provenance } from '../types/provenance.js';
import { SqliteStore } from '../../stores/sqlite/sqlite_store.js';
import type { GroundedRecallResult } from '../recall/grounded_recall.js';
import type { StrictRecallResult } from '../recall/strict_recall.js';

const at = 1_790_000_000_000;
const temp_db = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-batch1-'));
    return { db_path: join(directory, 'memory.db'), remove: () => rmSync(directory, { recursive: true, force: true }) };
};

const planned_node = (key: string, overrides: Partial<planned_node> = {}): planned_node => ({
    key,
    id: `test:${key}`,
    source_type: 'test',
    external_id: key,
    title: key,
    content: `node ${key}`,
    world_key: 'docs',
    zone: 'endocortex',
    facet: 'semantic',
    valid_from: at,
    valid_to: null,
    observed_at: at,
    recorded_at: at,
    version: '1',
    checksum: key,
    url: null,
    timestamp_seconds: null,
    permission: public_permission(),
    contract: {},
    provenance: {
        connector_id: 'test', source_type: 'test', external_id: key, url: null,
        version: '1', checksum: key, recorded_at: at, metadata: {},
    },
    entities: [],
    grounding_source: { id: 'test', kind: 'manual', reliability: 0.9 },
    metadata: {},
    ...overrides,
});

const planned_edge = (overrides: Partial<planned_edge> = {}): planned_edge => ({
    key: 'edge',
    from: 'from',
    to: 'to',
    type: 'grounds',
    confidence: 1,
    weight: 1,
    valid_from: at,
    valid_to: null,
    observed_at: at,
    recorded_at: at,
    metadata: {},
    ...overrides,
});

const plan = (id: string, nodes: planned_node[], overrides: Partial<HydrographImportPlan> = {}): HydrographImportPlan => ({
    connector_id: 'test',
    source_type: 'test',
    sync_item_id: id,
    recorded_at: at,
    worlds_to_create: [{
        key: 'docs', name: 'Docs', parent_key: null, zone: 'mixed',
        contracts: {}, metadata: {}, created_at: at,
    }],
    nodes_to_create: nodes,
    edges_to_create: [],
    entities_to_resolve: [],
    grounding_refs: [],
    contracts: [],
    provenance: [],
    deletion_or_supersession_actions: [],
    checksum: id,
    warnings: [],
    ...overrides,
});

const fixture_node = (id: string, overrides: Partial<HydroNode> = {}): HydroNode => {
    const text = 'I deployed the release build.';
    return create_hydro_node({
        id,
        content: { raw: text, canonical: text.toLowerCase(), summary: text },
        facets: { ...empty_facets(), episodic: { value: text, weight: 0.8 } },
        world: { world_id: 'world:test', parent_world_id: null, zone: 'endocortex', scope_path: ['test'] },
        temporal: { valid_from: at, valid_to: null, observed_at: at, recorded_at: at, superseded_at: null },
        contract: default_contract(),
        grounding: { worlddb_ref: null, source_ids: [], grounding_score: 0 },
        state: default_node_state(),
        vectors: { semantic: null, type_vector: null, world_vector: null },
        provenance: manual_provenance('test', at),
        ...overrides,
    });
};

test('LM-18 malformed source permissions normalize fail-closed and invalid overrides reject', async () => {
    const memory = createMemory({ store: 'memory' });
    const missing_arrays = await memory.ingest({
        id: 'contract:missing-arrays',
        user_id: 'u1',
        text: 'Team scoped note.',
        at,
        conflict_behavior: 'none',
        contract: {
            source_permission: { scope: 'team' } as unknown as NonNullable<Contract['source_permission']>,
        },
    });
    assert.deepEqual(missing_arrays.node.contract.source_permission, {
        scope: 'team', user_ids: [], team_ids: [], project_ids: [], source_id: null,
    });
    const denied = await memory.recall({ text: 'team scoped note', mode: 'strict', now: at }) as StrictRecallResult;
    assert.equal(denied.items.length, 0);
    assert.ok(denied.trace.candidates.some((candidate) => candidate.reasons.includes('permission context required for team')));
    const still_denied = await memory.recall({
        text: 'team scoped note', mode: 'strict', now: at,
        permission_context: { team_ids: ['team-1'] },
    }) as StrictRecallResult;
    assert.equal(still_denied.items.length, 0);
    assert.ok(still_denied.trace.candidates.some((candidate) => candidate.reasons.includes('team source permission denied')));

    await assert.rejects(
        memory.ingest({
            id: 'contract:bad-array',
            user_id: 'u1',
            text: 'Broken team permission.',
            at,
            contract: {
                source_permission: { scope: 'team', team_ids: 'team-1' } as unknown as NonNullable<Contract['source_permission']>,
            },
        }),
        /invalid contract: source_permission\.team_ids must be an array of strings/,
    );
    await assert.rejects(
        memory.ingest({
            id: 'contract:bad-boolean',
            user_id: 'u1',
            text: 'Broken reasoning flag.',
            at,
            contract: { use_for_reasoning: 'yes' as unknown as boolean },
        }),
        /invalid contract: use_for_reasoning must be a boolean/,
    );
    await assert.rejects(
        memory.ingest({
            id: 'contract:bad-privacy',
            user_id: 'u1',
            text: 'Broken privacy.',
            at,
            contract: { privacy_level: 'top-secret' as unknown as Contract['privacy_level'] },
        }),
        /invalid contract: privacy_level/,
    );

    const stats = await memory.getStats();
    assert.equal(stats.nodes, 1);
    assert.equal(stats.working_memory, 1);
});

test('LM-57 duplicate ingest does not mutate working memory or resolve new entities', async () => {
    const memory = createMemory({ store: 'memory' });
    const event = { id: 'dup:1', user_id: 'u1', text: 'Alice reviewed the release plan.', at };
    const first = await memory.ingest(event);
    const before = await memory.getStats();
    assert.equal(before.working_memory, 1);
    assert.equal(before.entities, 1);

    const duplicate = await memory.ingest({ ...event, entity_hints: [{ name: 'NewAlias', type: 'person' }] });
    assert.equal(duplicate.node.id, first.node.id);
    assert.deepEqual(duplicate.diff.created_node_ids, []);
    assert.deepEqual(duplicate.diff.resolved_entities, []);
    const after = await memory.getStats();
    assert.equal(after.working_memory, before.working_memory);
    assert.equal(after.entities, before.entities);
    assert.equal(after.nodes, before.nodes);
    assert.equal(after.edges, before.edges);
    await memory.close();
});

test('LM-58 explicit null skips embedding while undefined auto-embeds for ingest, recall, and import', async () => {
    let calls = 0;
    const vector = [1, 0, 0, 0, 0, 0, 0, 0];
    const memory = createMemory({
        store: 'memory',
        embedding_provider: () => {
            calls++;
            return vector;
        },
    });

    const null_event = await memory.ingest({ id: 'vector:null', user_id: 'u1', text: 'Null vector event.', at, vector: null });
    assert.equal(calls, 0);
    assert.equal(null_event.node.vectors.semantic, null);

    const auto_event = await memory.ingest({ id: 'vector:auto', user_id: 'u1', text: 'Auto vector event.', at });
    assert.equal(calls, 1);
    assert.deepEqual(auto_event.node.vectors.semantic, vector);

    const before_query = calls;
    await memory.recall({ text: 'null strict query', mode: 'strict', vector: null, now: at });
    assert.equal(calls, before_query);
    await memory.recall({ text: 'auto strict query', mode: 'strict', now: at });
    assert.equal(calls, before_query + 1);

    const before_associative = calls;
    await memory.recall({ text: 'null associative query', mode: 'associative', vector: null, now: at });
    assert.equal(calls, before_associative);
    await memory.recall({ text: 'auto associative query', mode: 'associative', now: at });
    assert.equal(calls, before_associative + 1);

    const before_import = calls;
    await memory.applyImportPlan(plan('plan:vectors', [
        planned_node('null', { id: 'plan:null', content: 'Plan null vector content.', vector: null }),
        planned_node('auto', { id: 'plan:auto', content: 'Plan auto vector content.' }),
    ]));
    assert.equal(calls - before_import, 1);
    assert.equal((await memory.explain('plan:null')).node?.vectors.semantic, null);
    assert.deepEqual((await memory.explain('plan:auto')).node?.vectors.semantic, vector);
    await memory.close();
});

test('LM-59 grounded_facts counts WorldDB facts rather than exocortex graph nodes', async () => {
    const memory = createMemory({ store: 'memory' });
    const shared = {
        user_id: 'u1',
        text: 'Shared external fact.',
        at,
        external: true,
        grounding_ref: 'fact:shared',
        source: { id: 'api', kind: 'api' as const, reliability: 0.9 },
    };
    await memory.ingest({ ...shared, id: 'exo:a' });
    await memory.ingest({ ...shared, id: 'exo:b' });
    let stats = await memory.getStats();
    assert.equal(stats.nodes, 2);
    assert.equal(stats.grounded_facts, 1);
    assert.equal((await memory.explain('exo:a')).node?.grounding.worlddb_ref, 'fact:shared');
    assert.equal((await memory.explain('exo:b')).node?.grounding.worlddb_ref, 'fact:shared');

    await memory.ingest({ ...shared, id: 'exo:c', text: 'Other external fact.', grounding_ref: 'fact:other' });
    stats = await memory.getStats();
    assert.equal(stats.nodes, 3);
    assert.equal(stats.grounded_facts, 2);
    await memory.close();
});

test('LM-27 supersedes clamps old validity to the replacement valid_from', async () => {
    const memory = createMemory({ store: 'memory' });
    const base = (world: string, id: string, text: string, time: number, extra: Record<string, unknown> = {}) =>
        memory.ingest({
            id, user_id: 'u1', world, text, at: time,
            ...extra,
        });

    await base('future', 'future:old', 'I prefer tea.', 1_000, { conflict_behavior: 'none', valid_from: 1_000 });
    await base('future', 'future:new', 'I prefer coffee.', 4_000, { conflict_behavior: 'supersede', valid_from: 5_000 });
    let old = (await memory.explain('future:old')).node;
    let replacement = (await memory.explain('future:new')).node;
    assert.equal(old?.temporal.valid_to, 5_000);
    assert.equal(old?.temporal.superseded_at, 4_000);
    assert.equal(old?.state.status, 'superseded');
    assert.equal(replacement?.temporal.valid_from, 5_000);

    await base('backdated', 'backdated:old', 'I prefer tea.', 1_000, { conflict_behavior: 'none', valid_from: 1_000 });
    await base('backdated', 'backdated:new', 'I prefer coffee.', 3_000, { conflict_behavior: 'supersede', valid_from: 2_000 });
    old = (await memory.explain('backdated:old')).node;
    replacement = (await memory.explain('backdated:new')).node;
    assert.equal(old?.temporal.valid_to, 2_000);
    assert.equal(old?.temporal.superseded_at, 3_000);
    assert.equal(replacement?.temporal.valid_from, 2_000);

    await base('clamped', 'clamped:old', 'I prefer tea.', 1_000, { conflict_behavior: 'none', valid_from: 1_000 });
    await base('clamped', 'clamped:new', 'I prefer coffee.', 3_000, { conflict_behavior: 'supersede', valid_from: 500 });
    old = (await memory.explain('clamped:old')).node;
    assert.equal(old?.temporal.valid_to, 1_000, 'old validity must never end before it starts');
    assert.equal(old?.temporal.superseded_at, 3_000);
    assert.ok((old?.temporal.valid_from ?? 0) <= (old?.temporal.valid_to ?? 0));

    const old_plan_at = 10_000;
    const new_valid_from = 12_000;
    const recorded_at = 13_000;
    await memory.applyImportPlan(plan('plan:old', [
        planned_node('old', {
            id: 'plan:old-node', content: 'I prefer tea.', conflict_behavior: 'none',
            valid_from: old_plan_at, observed_at: old_plan_at, recorded_at: old_plan_at,
        }),
    ], { recorded_at: old_plan_at, worlds_to_create: [{
        key: 'docs', name: 'Docs', parent_key: null, zone: 'mixed', contracts: {}, metadata: {}, created_at: old_plan_at,
    }] }));
    await memory.applyImportPlan(plan('plan:supersede', [
        planned_node('new', {
            id: 'plan:new-node', content: 'I prefer coffee.', conflict_behavior: 'none',
            valid_from: new_valid_from, observed_at: new_valid_from, recorded_at,
        }),
    ], {
        recorded_at,
        deletion_or_supersession_actions: [{
            type: 'supersede', target_node_id: 'plan:old-node', replacement_node_key: 'new',
            external_id: 'new', recorded_at, reason: 'preference changed',
        }],
    }));
    old = (await memory.explain('plan:old-node')).node;
    replacement = (await memory.explain('plan:new-node')).node;
    assert.equal(old?.temporal.valid_to, new_valid_from);
    assert.equal(old?.temporal.superseded_at, recorded_at);
    assert.equal(replacement?.temporal.valid_from, new_valid_from);
    assert.ok((await memory.explain('plan:new-node')).outgoing_edges.some((edge) => edge.type === 'supersedes' && edge.to === 'plan:old-node'));
    await memory.close();
});

test('LM-09 import grounds edges resolve exocortex node refs during grounded recall', async () => {
    const memory = createMemory({ store: 'memory' });
    const vector = [1, 0, 0, 0, 0, 0, 0, 0];
    const fact_ref = 'connector:test:fact-1:check-1';
    await memory.applyImportPlan(plan('plan:grounds', [
        planned_node('external', {
            id: 'audit:external', zone: 'exocortex', external_id: 'fact-1', checksum: 'check-1',
            content: 'The deployment report is green.', vector,
            grounding_source: { id: 'ci', kind: 'api', reliability: 0.9 },
        }),
        planned_node('memory', {
            id: 'audit:memory', zone: 'endocortex',
            content: 'Remember weekly status review.', vector,
        }),
    ], {
        checksum: 'grounds-plan',
        edges_to_create: [planned_edge({ key: 'grounds-edge', from: 'memory', to: 'external' })],
    }));

    const external = (await memory.explain('audit:external')).node;
    const memoryNode = (await memory.explain('audit:memory')).node;
    assert.equal(external?.grounding.worlddb_ref, fact_ref);
    assert.equal(memoryNode?.grounding.worlddb_ref, fact_ref);
    assert.ok((await memory.explain('audit:memory')).outgoing_edges.some((edge) => edge.type === 'grounds' && edge.to === 'audit:external'));

    const recalled = await memory.recall({ text: 'weekly status', mode: 'world_grounded', now: at }) as GroundedRecallResult;
    assert.equal(recalled.items.length, 1);
    assert.equal(recalled.items[0].fact_ref, fact_ref);
    await memory.close();
});

test('LM-30 auto-consolidated nodes belong to their actual world across reload', async () => {
    const { db_path, remove } = temp_db();
    try {
        const memory = createMemory({ store: 'sqlite', db_path, enable_consolidation: true, now: () => 1_000 });
        const first = await memory.ingest({
            id: 'source:w2', user_id: 'u1', world: 'beta',
            text: 'I deployed the release build.', at: 3_000, observed_at: 3_000,
        });
        const second = await memory.ingest({
            id: 'source:w1', user_id: 'u1', world: 'alpha',
            text: 'I deployed the release build.', at: 4_000, observed_at: 2_000,
        });
        assert.equal(first.diff.consolidated_node_ids.length, 0);
        assert.equal(second.diff.consolidated_node_ids.length, 1);
        const derived_id = second.diff.consolidated_node_ids[0];
        const beta_id = first.node.world.world_id;
        const alpha_id = second.node.world.world_id;
        assert.notEqual(alpha_id, beta_id);
        const derived = (await memory.explain(derived_id)).node;
        assert.equal(derived?.world.world_id, beta_id);
        assert.ok(second.diff.world_ids.includes(alpha_id));
        assert.ok(second.diff.world_ids.includes(beta_id));
        assert.ok((await memory.getWorld(beta_id))?.node_refs.includes(derived_id));
        assert.equal((await memory.getWorld(alpha_id))?.node_refs.includes(derived_id), false);
        await memory.close();

        const reopened = createMemory({ store: 'sqlite', db_path });
        const reloaded = (await reopened.explain(derived_id)).node;
        assert.equal(reloaded?.world.world_id, beta_id);
        assert.ok((await reopened.getWorld(beta_id))?.node_refs.includes(derived_id));
        assert.equal((await reopened.getWorld(alpha_id))?.node_refs.includes(derived_id), false);
        await reopened.close();
    } finally {
        remove();
    }
});

test('LM-28 consolidation derived identities and edges are stable across clock advances', async () => {
    const sources = [
        fixture_node('source:1', { temporal: { valid_from: 1_000, valid_to: null, observed_at: 1_000, recorded_at: 1_000, superseded_at: null } }),
        fixture_node('source:2', { temporal: { valid_from: 2_000, valid_to: null, observed_at: 2_000, recorded_at: 2_000, superseded_at: null } }),
    ];
    const first = consolidate_memories(sources, { now: 1_000 });
    assert.equal(first.memories.length, 1);
    assert.equal(first.edges.length, 2);
    const derived_id = first.memories[0].id;
    const edge_ids = first.edges.map((edge) => edge.id).sort();

    const later = consolidate_memories(sources, { now: 9_000 });
    assert.equal(later.memories[0].id, derived_id, 'derived node id must not include the clock');
    assert.deepEqual(later.edges.map((edge) => edge.id).sort(), edge_ids, 'derived edge ids must not include the clock');

    const deduped = consolidate_memories(sources, {
        now: 12_000,
        existing_node_ids: [derived_id],
        existing_edge_ids: edge_ids,
    });
    assert.equal(deduped.memories.length, 0);
    assert.equal(deduped.edges.length, 0);
    assert.ok(deduped.skipped.some((item) => item.reason === 'derived memory already exists'));

    let clock = 1_000;
    const memory = createMemory({ store: 'memory', enable_consolidation: true, now: () => clock });
    await memory.ingest({ id: 'repeat:1', user_id: 'u1', text: 'I deployed the release build.', at: 2_000 });
    const second = await memory.ingest({ id: 'repeat:2', user_id: 'u1', text: 'I deployed the release build.', at: 3_000 });
    assert.equal(second.diff.consolidated_node_ids.length, 1);
    const auto_derived = second.diff.consolidated_node_ids[0];
    const nodes_before = (await memory.getStats()).nodes;
    clock = 9_000;
    const third = await memory.ingest({ id: 'repeat:3', user_id: 'u1', text: 'I reviewed the metrics.' });
    assert.equal(third.diff.consolidated_node_ids.length, 0);
    const stats = await memory.getStats();
    assert.equal(stats.nodes, nodes_before + 1);
    assert.equal((await memory.explain(auto_derived)).node?.id, auto_derived);
    await memory.close();
});

test('LM-29 SQLite persists placement history verbatim and uses the injected clock', async () => {
    const { db_path, remove } = temp_db();
    try {
        let clock = 1_000;
        const memory = createMemory({ store: 'sqlite', db_path, now: () => clock });
        clock = 2_500;
        const first = await memory.ingest({ user_id: 'u1', text: 'First placement memory.' });
        assert.equal(first.node.temporal.recorded_at, 2_500);
        await memory.close();

        const raw = new Database(db_path);
        raw.prepare('UPDATE world_placements SET at = ? WHERE node_id = ?').run(7_777, first.node.id);
        raw.close();

        clock = 5_000;
        const reopened = createMemory({ store: 'sqlite', db_path, now: () => clock });
        clock = 6_000;
        const second = await reopened.ingest({ user_id: 'u1', text: 'Second placement memory.' });
        assert.equal(second.node.temporal.recorded_at, 6_000);
        await reopened.close();

        const reader = new SqliteStore(db_path, { readonly: true, file_must_exist: true });
        const placements = reader.load_placements();
        reader.close();
        assert.equal(placements.find((placement) => placement.node_id === first.node.id)?.at, 7_777,
            'restored placement history must not be synthesized from node timestamps');
        assert.equal(placements.find((placement) => placement.node_id === second.node.id)?.at, 6_000);
    } finally {
        remove();
    }
});

test('LM-29 legacy stores without world_placements reopen and ingest without crashing', async () => {
    const { db_path, remove } = temp_db();
    try {
        let clock = 1_000;
        const memory = createMemory({ store: 'sqlite', db_path, now: () => clock });
        clock = 2_000;
        const first = await memory.ingest({ user_id: 'u1', text: 'Legacy placement memory.' });
        await memory.close();

        const raw = new Database(db_path);
        raw.exec('DROP TABLE world_placements');
        raw.close();

        clock = 3_000;
        const reopened = createMemory({ store: 'sqlite', db_path, now: () => clock });
        const second = await reopened.ingest({ user_id: 'u1', text: 'Another legacy placement memory.' });
        assert.notEqual(second.node.id, first.node.id);
        assert.equal((await reopened.getStats()).nodes, 2);
        await reopened.close();

        const reader = new SqliteStore(db_path, { readonly: true, file_must_exist: true });
        assert.deepEqual(reader.load_placements(), []);
        reader.close();
    } finally {
        remove();
    }
});

const grounding_fixture = async (fact: string) => {
    const memory = createMemory({ store: 'memory', now: () => at });
    const external = (await memory.ingest({
        user_id: 'u1', text: fact, at, external: true, source: { id: 'ops-api', kind: 'api', reliability: 0.95 },
    })).node;
    return { memory, fact_ref: external.grounding.worlddb_ref as string };
};

for (const [reason, fact, text] of [
    ['shares only function words', 'The weather in Oslo is rainy.', 'The staging database password rotation is on Friday.'],
    ['shares one content word', 'The server is in Finland.', 'The server password is rotated weekly.'],
    ['gives the same subject another value', 'The server is in Finland.', 'The server is in Germany.'],
    ['negates the statement', 'The server is not in Finland.', 'The server is in Finland.'],
    ['covers only one of two claims', 'The server is in Finland.', 'The server is in Finland. The database is in Germany.'],
]) {
    test(`ingest does not ground a memory to a fact that ${reason}`, async () => {
        const { memory } = await grounding_fixture(fact);
        const result = await memory.ingest({ user_id: 'u1', text, at });
        assert.deepEqual(result.node.grounding, { worlddb_ref: null, source_ids: [], grounding_score: 0 });
        assert.equal(result.edges.some((edge) => edge.type === 'grounds'), false);

        const strict = await memory.recall({ text, mode: 'strict', now: at }) as StrictRecallResult;
        assert.equal(strict.items.some((item) => item.node.id === result.node.id), false);
        const grounded = await memory.recall({ text, mode: 'world_grounded', now: at }) as GroundedRecallResult;
        assert.equal(grounded.items.length, 0);
        await memory.close();
    });
}

for (const [claim, fact, text] of [
    ['a located_in claim', 'The server is currently in Finland.', 'the server is in Finland'],
    ['a copula claim', 'The release artifact is signed before tagging.', 'The release artifact is signed before tagging'],
    ['a claim wrapped over two lines', 'The server is in the Helsinki\ndata center.', 'The server is in the Helsinki data center.'],
    ['the claim with other spacing', 'The  server is in the  data center.', 'The server is in the data center.'],
    ['the claim among others', 'The database is in Germany. The server is in Finland.', 'The server is in Finland.'],
]) {
    test(`ingest grounds a memory to an external fact that states ${claim}`, async () => {
        const { memory, fact_ref } = await grounding_fixture(fact);
        const result = await memory.ingest({ user_id: 'u1', text, at });
        assert.equal(result.node.grounding.worlddb_ref, fact_ref);
        assert.equal(result.edges.filter((edge) => edge.type === 'grounds').length, 1);

        const strict = await memory.recall({ text, mode: 'strict', now: at }) as StrictRecallResult;
        assert.ok(strict.items.some((item) => item.node.id === result.node.id));
        const grounded = await memory.recall({ text, mode: 'world_grounded', now: at }) as GroundedRecallResult;
        assert.deepEqual(grounded.items.map((item) => [item.node.id, item.fact_ref]), [[result.node.id, fact_ref]]);
        await memory.close();
    });
}

test('ingest skips a higher-ranked search hit that does not state the claim', async () => {
    const memory = createMemory({ store: 'memory', now: () => at });
    const source = { id: 'ops-api', kind: 'api' as const, reliability: 0.95 };
    // Both facts share every word of the memory, so search breaks the tie by ref.
    await memory.ingest({
        user_id: 'u1', text: 'The old server is in Finland and the new one is in Germany.', at, external: true, source, grounding_ref: 'fact:a',
    });
    await memory.ingest({ user_id: 'u1', text: 'The new server is in Finland.', at, external: true, source, grounding_ref: 'fact:b' });
    const result = await memory.ingest({ user_id: 'u1', text: 'The new server is in Finland.', at: at + 1 });
    assert.equal(result.node.grounding.worlddb_ref, 'fact:b');
    await memory.close();
});

for (const text of ["I'm in Paris.", 'Contact me via alice@example.com.']) {
    test(`ingest compares speakers when it grounds "${text}"`, async () => {
        const memory = createMemory({ store: 'memory', now: () => at });
        const external = (await memory.ingest({
            user_id: 'u1', text, at, speaker: 'Alice', external: true, source: { id: 'ops-api', kind: 'api', reliability: 0.95 },
        })).node;
        const same = await memory.ingest({ user_id: 'u1', text, at, speaker: 'Alice' });
        assert.equal(same.node.grounding.worlddb_ref, external.grounding.worlddb_ref);
        const other = await memory.ingest({ user_id: 'u1', text, at, speaker: 'Bob' });
        assert.equal(other.node.grounding.worlddb_ref, null);
        await memory.close();
    });
}

for (const reopen of [false, true]) {
    test(`ingest grounds to the current revision of an updated fact${reopen ? ' after a restart' : ''}`, async () => {
        const { db_path, remove } = temp_db();
        let memory = createMemory({ store: 'sqlite', db_path, now: () => at });
        const source = { id: 'ops-api', kind: 'api' as const, reliability: 0.95 };
        const revision = { user_id: 'u1', speaker: 'Bob', external: true, source, grounding_ref: 'fact:bob' };
        await memory.ingest({ ...revision, id: 'n1', text: "I'm in Paris.", at });
        const current = (await memory.ingest({ ...revision, id: 'n2', text: "I'm in Rome.", at: at + 5 })).node;
        if (reopen) {
            await memory.close();
            memory = createMemory({ store: 'sqlite', db_path, now: () => at });
        }
        const bob = await memory.ingest({ user_id: 'u1', speaker: 'Bob', text: "I'm in Rome.", at: at + 6 });
        assert.equal(bob.node.grounding.worlddb_ref, 'fact:bob');
        assert.deepEqual(bob.edges.filter((edge) => edge.type === 'grounds').map((edge) => edge.to), [current.id]);
        const unnamed = await memory.ingest({ user_id: 'u1', text: "I'm in Rome.", at: at + 7 });
        assert.equal(unnamed.node.grounding.worlddb_ref, null);
        await memory.close();
        remove();
    });
}

test('ingest keeps an explicit grounding_ref whatever the fact says', async () => {
    const { memory, fact_ref } = await grounding_fixture('The weather in Oslo is rainy.');
    const result = await memory.ingest({ user_id: 'u1', text: 'The server is in Germany.', at, grounding_ref: fact_ref });
    assert.equal(result.node.grounding.worlddb_ref, fact_ref);
    assert.equal(result.edges.filter((edge) => edge.type === 'grounds').length, 1);
    await memory.close();
});
