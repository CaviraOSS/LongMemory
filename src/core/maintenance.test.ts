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
*  file  : src/core/maintenance.test.ts
*  usage : regression tests for retention, compaction, purge, readonly guards, and decay pagination
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { public_permission } from './connectors/permission.js';
import type { HydrographImportPlan, planned_edge, planned_node } from './connectors/source_event.js';
import { createMemory } from './create_memory.js';

const at = 1_790_000_000_000;

const temp_db = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-maintenance-'));
    return { db_path: join(directory, 'memory.db'), remove: () => rmSync(directory, { recursive: true, force: true }) };
};

const planned_node = (key: string, overrides: Partial<planned_node> = {}): planned_node => ({
    key,
    id: `maintenance:${key}`,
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
    type: 'refers_to',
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

test('LM-39 audit and cold log retention prunes automatically, on close, and through explicit APIs', async () => {
    const { db_path, remove } = temp_db();
    const close_db = temp_db();
    try {
        const memory = createMemory({
            store: 'sqlite', db_path, user_id: 'u1', enable_cold_log: true, now: () => 1_000,
            retention: { audit: { max_rows: 2 }, cold_logs: { before: 2_500 } },
        });
        try {
            for (const [index, time] of [1_000, 2_000, 3_000, 4_000].entries()) {
                await memory.ingest({
                    id: `retain:${index}`, user_id: 'u1', text: `Retention event number ${index}.`,
                    at: time, observed_at: time,
                });
            }
            const inspect = (sql: string): unknown[] => {
                const db = new Database(db_path, { readonly: true });
                try {
                    database_pragma(db);
                    return db.prepare(sql).all();
                } finally {
                    db.close();
                }
            };
            assert.deepEqual(inspect(`SELECT at FROM audit_log ORDER BY audit_id`), [{ at: 3_000 }, { at: 4_000 }]);
            assert.deepEqual(inspect(`SELECT recorded_at FROM cold_logs ORDER BY log_id`), [{ recorded_at: 3_000 }, { recorded_at: 4_000 }]);

            assert.deepEqual(await memory.pruneAuditLog({ before: 3_500 }), { removed: 1 });
            assert.deepEqual(inspect(`SELECT at FROM audit_log ORDER BY audit_id`), [{ at: 4_000 }]);
            assert.deepEqual(await memory.pruneAuditLog(), { removed: 0 }, 'default call reuses configured retention');

            assert.deepEqual(await memory.pruneColdLogs({ max_rows: 1 }), { removed: 1 });
            assert.deepEqual(inspect(`SELECT recorded_at FROM cold_logs ORDER BY log_id`), [{ recorded_at: 4_000 }]);
            assert.deepEqual(await memory.pruneColdLogs(), { removed: 0 });

            await assert.rejects(memory.pruneAuditLog({ before: Number.NaN }), /audit_retention before must be finite/);
            await assert.rejects(memory.pruneColdLogs({ max_rows: 1.5 }), /cold_log_retention max_rows must be a non-negative safe integer/);
        } finally {
            await memory.close();
        }

        const closing = createMemory({
            store: 'sqlite', db_path: close_db.db_path, now: () => 1_000,
            audit_retention: { max_rows: 2 },
            retention: { audit: { max_rows: 1 } },
        });
        await closing.ingest({ id: 'close:seed', user_id: 'u1', text: 'Close retention seed.', at: 1_000, observed_at: 1_000 });
        const raw = new Database(close_db.db_path);
        try {
            const insert = raw.prepare(`INSERT INTO audit_log
                (tenant_id, user_id, edge_type, at, affected_node_ids_json, summary, audit_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)`);
            for (let index = 0; index < 3; index++) {
                insert.run('default', 'default', 'manual', 1_000 + index, '[]', `manual ${index}`, '{}');
            }
        } finally {
            raw.close();
        }
        await closing.close();
        const verify = new Database(close_db.db_path, { readonly: true });
        try {
            const count = verify.prepare('SELECT count(*) AS count FROM audit_log').get() as { count: number };
            assert.equal(count.count, 2, 'explicit audit_retention overrides the retention alias and close prunes');
        } finally {
            verify.close();
        }
    } finally {
        remove();
        close_db.remove();
    }
});

const database_pragma = (db: Database.Database): void => {
    db.pragma('busy_timeout = 5000');
};

test('LM-39 sketch journal compacts through the API, threshold, and close without losing state', async () => {
    const { db_path, remove } = temp_db();
    const auto_db = temp_db();
    try {
        const memory = createMemory({
            store: 'sqlite', db_path, user_id: 'u1', now: () => 1_000,
            sketch_operation_compaction_threshold: 100,
        });
        try {
            for (let index = 0; index < 2; index++) {
                await memory.ingest({
                    id: `sketch:${index}`, user_id: 'u1', text: `Sketch event ${index} from Alice.`,
                    at: 1_000 + index, observed_at: 1_000 + index,
                    tags: ['release'], entity_hints: [{ name: 'Alice', type: 'person' }],
                });
            }
            const before = new Database(db_path, { readonly: true });
            const operations = before.prepare(`SELECT count(*) AS count, COALESCE(MAX(operation_id), 0) AS max_id
                FROM sketch_operations WHERE tenant_id=? AND user_id=?`).get('default', 'u1') as { count: number; max_id: number };
            const state_before = before.prepare(`SELECT applied_operation_id FROM sketch_states
                WHERE tenant_id=? AND user_id=? AND sketch_key=?`).get('default', 'u1', 'global') as { applied_operation_id: number };
            before.close();
            assert.ok(operations.count > 0);
            assert.equal(state_before.applied_operation_id, 0);

            assert.deepEqual(await memory.compactSketches(2_500), { pruned: operations.count, compacted: 1 });
            const after = new Database(db_path, { readonly: true });
            const remaining = after.prepare(`SELECT count(*) AS count FROM sketch_operations
                WHERE tenant_id=? AND user_id=?`).get('default', 'u1') as { count: number };
            const state_after = after.prepare(`SELECT applied_operation_id, updated_at FROM sketch_states
                WHERE tenant_id=? AND user_id=? AND sketch_key=?`).get('default', 'u1', 'global') as {
                applied_operation_id: number; updated_at: number;
            };
            after.close();
            assert.equal(remaining.count, 0);
            assert.equal(state_after.applied_operation_id, operations.max_id);
            assert.equal(state_after.updated_at, 2_500);
            assert.deepEqual(await memory.compactSketches(3_000), { pruned: 0, compacted: 0 });

            await memory.ingest({
                id: 'sketch:2', user_id: 'u1', text: 'Sketch event 2 from Alice.',
                at: 3_000, observed_at: 3_000, tags: ['release'], entity_hints: [{ name: 'Alice', type: 'person' }],
            });
            await assert.rejects(memory.compactSketches(Number.NaN), /sketch compaction time must be finite/);
        } finally {
            await memory.close();
        }

        const reopened = createMemory({ store: 'sqlite', db_path, user_id: 'u1' });
        try {
            assert.equal((await reopened.getStats()).nodes, 3);
            assert.ok(await reopened.loadNode('sketch:2'));
        } finally {
            await reopened.close();
        }

        const auto = createMemory({
            store: 'sqlite', db_path: auto_db.db_path, user_id: 'u1', now: () => 1_000,
            sketch_operation_compaction_threshold: 2,
        });
        try {
            await auto.ingest({
                id: 'auto:0', user_id: 'u1', text: 'Automatic compaction event from Alice.',
                at: 1_000, observed_at: 1_000, tags: ['release'], entity_hints: [{ name: 'Alice', type: 'person' }],
            });
            const db = new Database(auto_db.db_path, { readonly: true });
            try {
                const rows = db.prepare(`SELECT count(*) AS count FROM sketch_operations
                    WHERE tenant_id=? AND user_id=?`).get('default', 'u1') as { count: number };
                const state = db.prepare(`SELECT applied_operation_id FROM sketch_states
                    WHERE tenant_id=? AND user_id=? AND sketch_key=?`).get('default', 'u1', 'global') as { applied_operation_id: number };
                assert.ok(rows.count < 2, 'auto compaction keeps the operation journal below the threshold');
                assert.ok(state.applied_operation_id > 0);
            } finally {
                db.close();
            }
        } finally {
            await auto.close();
        }
    } finally {
        remove();
        auto_db.remove();
    }
});

test('LM-39 purge removes nodes, edges, world references, placements, graph state, and records an audit entry', async () => {
    const { db_path, remove } = temp_db();
    try {
        const memory = createMemory({ store: 'sqlite', db_path, now: () => at });
        await memory.applyImportPlan(plan('plan:purge', [
            planned_node('a', { id: 'purge:a', content: 'Purge target alpha.' }),
            planned_node('b', { id: 'purge:b', content: 'Purge target beta.' }),
        ], {
            edges_to_create: [planned_edge({ key: 'purge-edge', from: 'a', to: 'b', type: 'refers_to' })],
        }));
        const node_a = (await memory.explain('purge:a')).node;
        const node_b = (await memory.explain('purge:b')).node;
        assert.ok(node_a && node_b);
        const world_id = node_a.world.world_id;
        const edge = (await memory.explain('purge:a')).outgoing_edges.find((item) => item.type === 'refers_to');
        assert.ok(edge);
        assert.ok((await memory.getWorld(world_id))?.node_refs.includes('purge:a'));
        assert.ok((await memory.getWorld(world_id))?.edge_refs.includes(edge.id));

        const result = await memory.purgeNodes(['purge:b', 'purge:a', 'purge:b']);
        assert.deepEqual(result, {
            nodes: 2, edges: 1, contradictions: 0, world_node_refs: 2, world_edge_refs: 1, placements: 2,
        });
        assert.equal((await memory.explain('purge:a')).node, null);
        assert.deepEqual((await memory.explain('purge:a')).outgoing_edges, []);
        assert.deepEqual((await memory.explain('purge:b')).incoming_edges, []);
        assert.deepEqual((await memory.getWorld(world_id))?.node_refs, []);
        assert.deepEqual((await memory.getWorld(world_id))?.edge_refs, []);
        const stats = await memory.getStats();
        assert.equal(stats.nodes, 0);
        assert.equal(stats.edges, 0);

        await assert.rejects(memory.purgeNodes('purge:a' as unknown as string[]), /purge node_ids must be an array/);
        await assert.rejects(memory.purgeNodes(['']), /purge node_ids must be non-empty strings/);
        await memory.close();

        const raw = new Database(db_path, { readonly: true });
        try {
            const audit = raw.prepare(`SELECT edge_type, summary, affected_node_ids_json, audit_json
                FROM audit_log WHERE edge_type='purge' ORDER BY audit_id DESC LIMIT 1`).get() as {
                edge_type: string; summary: string; affected_node_ids_json: string; audit_json: string;
            };
            assert.equal(audit.edge_type, 'purge');
            assert.equal(audit.summary, 'purged 2 nodes');
            assert.deepEqual(JSON.parse(audit.affected_node_ids_json), ['purge:b', 'purge:a']);
            const audit_json = JSON.parse(audit.audit_json) as Record<string, unknown>;
            assert.deepEqual(audit_json.requested_node_ids, ['purge:b', 'purge:a']);
            assert.equal(audit_json.nodes, 2);
            const placements = raw.prepare(`SELECT count(*) AS count FROM world_placements
                WHERE node_id IN ('purge:a', 'purge:b')`).get() as { count: number };
            assert.equal(placements.count, 0);
            const node_refs = raw.prepare(`SELECT count(*) AS count FROM world_node_refs
                WHERE node_id IN ('purge:a', 'purge:b')`).get() as { count: number };
            assert.equal(node_refs.count, 0);
            const edge_refs = raw.prepare(`SELECT count(*) AS count FROM world_edge_refs WHERE edge_id=?`).get(edge.id) as { count: number };
            assert.equal(edge_refs.count, 0);
            const nodes = raw.prepare(`SELECT count(*) AS count FROM hydro_nodes`).get() as { count: number };
            assert.equal(nodes.count, 0);
        } finally {
            raw.close();
        }

        const reopened = createMemory({ store: 'sqlite', db_path });
        try {
            assert.equal(await reopened.loadNode('purge:a'), null);
            const world = await reopened.getWorld(world_id);
            assert.deepEqual(world?.node_refs, []);
            assert.deepEqual(world?.edge_refs, []);
            const reopened_stats = await reopened.getStats();
            assert.equal(reopened_stats.nodes, 0);
            assert.equal(reopened_stats.edges, 0);
        } finally {
            await reopened.close();
        }
    } finally {
        remove();
    }
});

test('LM-39 maintenance APIs reject readonly stores and validate configuration and arguments', async () => {
    const { db_path, remove } = temp_db();
    try {
        const seed = createMemory({ store: 'sqlite', db_path, now: () => 1_000 });
        const ingested = await seed.ingest({ id: 'readonly:node', user_id: 'u1', text: 'Readonly guard node.', at: 1_000, observed_at: 1_000 });
        await seed.close();

        const readonly_memory = createMemory({ store: 'sqlite', db_path, readonly: true });
        try {
            assert.equal((await readonly_memory.loadNode(ingested.node.id))?.id, ingested.node.id);
            await assert.rejects(readonly_memory.runDecay({ now: 2_000 }), /readonly/);
            await assert.rejects(readonly_memory.reinforce(ingested.node.id), /readonly/);
            await assert.rejects(readonly_memory.pruneAuditLog({ max_rows: 1 }), /readonly/);
            await assert.rejects(readonly_memory.pruneColdLogs({ max_rows: 1 }), /readonly/);
            await assert.rejects(readonly_memory.compactSketches(), /readonly/);
            await assert.rejects(readonly_memory.purgeNodes([ingested.node.id]), /readonly/);
            await assert.rejects(readonly_memory.setSpaceQuota({ memories: 1, embeddings: 1 }), /readonly/);
            await assert.rejects(readonly_memory.applyImportPlan(plan('plan:ro', [planned_node('ro')])), /readonly/);
        } finally {
            await readonly_memory.close();
        }

        assert.throws(() => createMemory({
            store: 'sqlite', db_path: ':memory:', audit_retention: { before: Number.NaN },
        }), /audit_retention before must be finite/);
        assert.throws(() => createMemory({
            store: 'sqlite', db_path: ':memory:', audit_retention: { max_rows: -1 },
        }), /audit_retention max_rows must be a non-negative safe integer/);
        assert.throws(() => createMemory({
            store: 'sqlite', db_path: ':memory:', retention: { audit: { max_rows: 1.5 } },
        }), /audit_retention max_rows must be a non-negative safe integer/);
        assert.throws(() => createMemory({
            store: 'sqlite', db_path: ':memory:', cold_log_retention: { before: Number.POSITIVE_INFINITY },
        }), /cold_log_retention before must be finite/);
        assert.throws(() => createMemory({
            store: 'sqlite', db_path: ':memory:', sketch_operation_compaction_threshold: -1,
        }), /sketch_operation_compaction_threshold must be a non-negative safe integer/);
        assert.throws(() => createMemory({
            store: 'sqlite', db_path: ':memory:', sketch_operation_compaction_threshold: 1.5,
        }), /sketch_operation_compaction_threshold must be a non-negative safe integer/);

        const memory_only = createMemory({ store: 'memory' });
        try {
            assert.deepEqual(await memory_only.pruneAuditLog(), { removed: 0 });
            assert.deepEqual(await memory_only.pruneColdLogs(), { removed: 0 });
            assert.deepEqual(await memory_only.compactSketches(), { pruned: 0, compacted: 0 });
            await assert.rejects(memory_only.purgeNodes(['node:missing']), /memory purge requires a SQLite store/);
        } finally {
            await memory_only.close();
        }
    } finally {
        remove();
    }
});

test('LM-40 runDecay keyset pagination uses stable cursors, world subtrees, and completes without gaps', async () => {
    const memory = createMemory({ store: 'sqlite', db_path: ':memory:', now: () => 1_000 });
    try {
        for (const id of ['decay:c', 'decay:a', 'decay:b']) {
            await memory.ingest({ id, user_id: 'u1', text: `Decay note ${id}.`, at: 1_000, observed_at: 1_000 });
        }
        const decay_at = 1_790_000_000_000;
        const first = await memory.runDecay({ now: decay_at, limit: 2, min_change: 0 });
        assert.equal(first.scanned, 2);
        assert.equal(first.updated, 2);
        assert.equal(first.node_ids.length, 2);
        assert.equal(first.complete, false);
        assert.ok(first.next_cursor);
        assert.equal(first.next_cursor, first.node_ids.at(-1));
        assert.equal(first.tiers.hot + first.tiers.warm + first.tiers.cold, first.scanned);
        assert.deepEqual(first.node_ids, [...first.node_ids].sort());

        const second = await memory.runDecay({ now: decay_at, limit: 2, after_id: first.next_cursor ?? undefined, min_change: 0 });
        assert.equal(second.scanned, 1);
        assert.equal(second.updated, 1);
        assert.equal(second.complete, true);
        assert.equal(second.next_cursor, null);
        assert.equal(second.tiers.hot + second.tiers.warm + second.tiers.cold, second.scanned);
        const all = [...first.node_ids, ...second.node_ids];
        assert.deepEqual([...new Set(all)].sort(), ['decay:a', 'decay:b', 'decay:c']);
        assert.equal(all.length, 3);

        const done = await memory.runDecay({ now: decay_at, limit: 5, after_id: 'decay:z', min_change: 0 });
        assert.equal(done.scanned, 0);
        assert.equal(done.updated, 0);
        assert.equal(done.complete, true);
        assert.equal(done.next_cursor, null);

        const exported = await memory.exportSpaceRecords({ unrestricted: true, limit: 100 });
        const decay_audits = exported.audit.filter((entry) => entry.kind === 'decay');
        assert.equal(decay_audits.length, 2);
        assert.deepEqual(decay_audits.flatMap((entry) => entry.affected_node_ids).sort(), ['decay:a', 'decay:b', 'decay:c']);

        await assert.rejects(memory.runDecay({ now: Number.NaN }), /decay time must be finite/);
        await assert.rejects(memory.runDecay({ limit: 0 }), /decay limit must be an integer between 1 and 10000/);
        await assert.rejects(memory.runDecay({ limit: 1.5 }), /decay limit must be an integer between 1 and 10000/);
        await assert.rejects(memory.runDecay({ min_change: 2 }), /min_change must be between 0 and 1/);
    } finally {
        await memory.close();
    }

    const worlds = createMemory({ store: 'sqlite', db_path: ':memory:', now: () => at });
    try {
        await worlds.applyImportPlan(plan('plan:decay-worlds', [
            planned_node('parent-node', { id: 'decay:plan:parent', content: 'Parent world note.', world_key: 'parent' }),
            planned_node('child-node', { id: 'decay:plan:child', content: 'Child world note.', world_key: 'child' }),
            planned_node('sibling-node', { id: 'decay:plan:sibling', content: 'Sibling world note.', world_key: 'sibling' }),
        ], {
            worlds_to_create: [
                { key: 'parent', name: 'Parent', parent_key: null, zone: 'mixed', contracts: {}, metadata: {}, created_at: at },
                { key: 'child', name: 'Child', parent_key: 'parent', zone: 'mixed', contracts: {}, metadata: {}, created_at: at },
                { key: 'sibling', name: 'Sibling', parent_key: null, zone: 'mixed', contracts: {}, metadata: {}, created_at: at },
            ],
        }));
        const parent_world_id = (await worlds.explain('decay:plan:parent')).node?.world.world_id;
        assert.ok(parent_world_id);
        const seen: string[] = [];
        let cursor: string | undefined;
        let pages = 0;
        for (;;) {
            const page = await worlds.runDecay({
                world_id: parent_world_id, after_id: cursor, limit: 1, now: at + 10_000_000, min_change: 0,
            });
            assert.equal(page.scanned, 1);
            seen.push(...page.node_ids);
            pages++;
            if (page.complete) {
                assert.equal(page.next_cursor, null);
                break;
            }
            cursor = page.next_cursor ?? undefined;
            assert.ok(cursor);
        }
        assert.equal(pages, 2);
        assert.deepEqual(seen.sort(), ['decay:plan:child', 'decay:plan:parent']);
    } finally {
        await worlds.close();
    }

    const memory_store = createMemory({ store: 'memory', now: () => 1_000 });
    try {
        await memory_store.ingest({ id: 'mem:a', user_id: 'u1', text: 'Memory store decay a.', at: 1_000, observed_at: 1_000 });
        await memory_store.ingest({ id: 'mem:b', user_id: 'u1', text: 'Memory store decay b.', at: 1_000, observed_at: 1_000 });
        const page = await memory_store.runDecay({ now: 1_790_000_000_000, limit: 1, min_change: 0 });
        assert.equal(page.scanned, 1);
        assert.equal(page.complete, false);
        const next = await memory_store.runDecay({
            now: 1_790_000_000_000, after_id: page.next_cursor ?? undefined, limit: 1, min_change: 0,
        });
        assert.equal(next.scanned, 1);
        assert.equal(next.complete, true);
        assert.deepEqual([...page.node_ids, ...next.node_ids].sort(), ['mem:a', 'mem:b']);
    } finally {
        await memory_store.close();
    }
});

test('space export keeps audit entries with empty affected_node_ids when nodes are denied', async () => {
    const { db_path, remove } = temp_db();
    try {
        const memory = createMemory({ store: 'sqlite', db_path, user_id: 'u1', now: () => at });
        try {
            await memory.ingest({
                id: 'audit:node', user_id: 'u1', text: 'Audit visibility node.', at, observed_at: at,
            });
        } finally {
            await memory.close();
        }
        const raw = new Database(db_path);
        try {
            const insert = raw.prepare(`INSERT INTO audit_log
                (tenant_id, user_id, edge_type, at, affected_node_ids_json, summary, audit_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)`);
            insert.run('default', 'u1', 'manual_empty', at + 1, '[]', 'empty audit', '{}');
            insert.run('default', 'u1', 'manual_node', at + 2, '["audit:node"]', 'node audit', '{}');
        } finally {
            raw.close();
        }
        const reopened = createMemory({ store: 'sqlite', db_path, user_id: 'u1', now: () => at });
        try {
            const exported = await reopened.exportSpaceRecords({
                limit: 100,
                permission_context: { node_allowed: () => false },
            });
            assert.ok(exported.audit.some((entry) => entry.kind === 'manual_empty' && entry.affected_node_ids.length === 0));
            assert.ok(!exported.audit.some((entry) => entry.kind === 'manual_node'));
        } finally {
            await reopened.close();
        }
    } finally {
        remove();
    }
});
