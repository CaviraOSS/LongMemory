import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createMemory } from '../../core/create_memory.js';
import { create_hydro_node } from '../../core/memory/durable_graph.js';
import { default_contract } from '../../core/types/contract.js';
import { empty_facets } from '../../core/types/facets.js';
import { default_node_state } from '../../core/types/node_state.js';
import { manual_provenance } from '../../core/types/provenance.js';
import { SqliteStore } from './sqlite_store.js';

const at = 1_790_000_000_000;

const make_node = (id: string, world_id: string, text: string) => create_hydro_node({
    id,
    content: { raw: text, canonical: text.toLowerCase(), summary: text },
    facets: empty_facets(),
    world: { world_id, parent_world_id: null, zone: 'endocortex', scope_path: ['test'] },
    temporal: { valid_from: at, observed_at: at, recorded_at: at, valid_to: null, superseded_at: null },
    contract: default_contract(),
    grounding: { worlddb_ref: null, source_ids: [], grounding_score: 0 },
    state: default_node_state(),
    vectors: { semantic: null, type_vector: null, world_vector: null },
    provenance: manual_provenance('test', at),
    metadata: {},
});

test('corrupt rows advance export and decay raw cursors without stalling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-store-pagination-'));
    const db_path = join(dir, 'memory.db');
    try {
        const memory = createMemory({ store: 'sqlite', db_path, user_id: 'u1', now: () => at });
        try {
            await memory.ingest({ id: 'page:a', user_id: 'u1', text: 'Page note alpha.', at, observed_at: at });
            await memory.ingest({ id: 'page:b', user_id: 'u1', text: 'Page note beta.', at, observed_at: at });
            await memory.ingest({ id: 'page:c', user_id: 'u1', text: 'Page note gamma.', at, observed_at: at });
        } finally {
            await memory.close();
        }
        const raw = new Database(db_path);
        try {
            raw.prepare('UPDATE hydro_nodes SET node_json = ? WHERE tenant_id = ? AND user_id = ? AND node_id = ?')
                .run('{not-json', 'default', 'u1', 'page:b');
        } finally {
            raw.close();
        }

        const reopened = createMemory({ store: 'sqlite', db_path, user_id: 'u1', now: () => at });
        try {
            const first = await reopened.exportSpaceRecords({ unrestricted: true, limit: 1 });
            assert.deepEqual(first.provenance.map((entry) => entry.node_id), ['page:a']);
            assert.ok(first.next_node_after !== null);

            const second = await reopened.exportSpaceRecords({
                unrestricted: true, limit: 1, node_after: first.next_node_after ?? undefined,
            });
            assert.deepEqual(second.provenance, []);
            assert.ok(second.next_node_after !== null, 'corrupt boundary row must still advance the cursor');

            const third = await reopened.exportSpaceRecords({
                unrestricted: true, limit: 1, node_after: second.next_node_after ?? undefined,
            });
            assert.deepEqual(third.provenance.map((entry) => entry.node_id), ['page:c']);
            assert.equal(third.next_node_after, null);

            const decay_at = at + 10_000_000;
            const decay_first = await reopened.runDecay({ now: decay_at, limit: 1, min_change: 0 });
            assert.deepEqual(decay_first.node_ids, ['page:a']);
            assert.equal(decay_first.complete, false);
            assert.equal(decay_first.next_cursor, 'page:a');

            const decay_second = await reopened.runDecay({
                now: decay_at, after_id: decay_first.next_cursor ?? undefined, limit: 1, min_change: 0,
            });
            assert.equal(decay_second.scanned, 0);
            assert.equal(decay_second.complete, false);
            assert.equal(decay_second.next_cursor, 'page:b');

            const decay_third = await reopened.runDecay({
                now: decay_at, after_id: decay_second.next_cursor ?? undefined, limit: 1, min_change: 0,
            });
            assert.deepEqual(decay_third.node_ids, ['page:c']);
            assert.equal(decay_third.complete, true);
            assert.equal(decay_third.next_cursor, null);
        } finally {
            await reopened.close();
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('large id and world lists are chunked for keyset loads and purge', () => {
    const store = new SqliteStore(':memory:');
    try {
        const total = 1_050;
        const ids = Array.from({ length: total }, (_, index) => `node:chunk:${String(index).padStart(4, '0')}`);
        const world_ids = ids.map((_, index) => `world:chunk:${index}`);
        for (const [index, id] of ids.entries()) {
            store.save_node(make_node(id, world_ids[index], `Chunk note ${index}.`));
        }

        const page = store.load_nodes_by_id_keyset({ limit: total, world_ids });
        assert.equal(page.nodes.length, total);
        assert.equal(page.has_more, false);
        assert.equal(page.next_cursor, null);
        assert.equal(page.nodes[0].id, ids[0]);
        assert.equal(page.nodes.at(-1)?.id, ids.at(-1));

        const purged = store.purge_nodes(ids);
        assert.equal(purged.nodes, total);
        const remaining = store.database.prepare('SELECT count(*) AS count FROM hydro_nodes').get() as { count: number };
        assert.equal(remaining.count, 0);
    } finally {
        store.close();
    }
});

test('corrupt JSON loaders fail closed and record runtime issues with table and record ids', () => {
    const store = new SqliteStore(':memory:');
    try {
        const db = store.database;
        db.prepare(`INSERT INTO hydro_edges
            (tenant_id, user_id, edge_id, from_id, to_id, edge_type, confidence, weight,
             valid_from, valid_to, observed_at, recorded_at, handler, edge_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            'default', 'default', 'edge:bad', 'a', 'b', 'supports', 1, 1, 1, null, 1, 1, null, '{bad',
        );
        db.prepare(`INSERT INTO worlds
            (tenant_id, user_id, world_id, parent_world_id, name, zone, content_hash, world_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            'default', 'default', 'world:bad', null, 'Bad', 'endocortex', 'hash', '{bad', 1,
        );
        db.prepare(`INSERT INTO entities
            (tenant_id, user_id, entity_id, canonical_name, entity_type, confidence, entity_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
            'default', 'default', 'entity:bad', 'Bad', 'thing', 1, '{bad', 1,
        );
        db.prepare(`INSERT INTO grounded_facts
            (tenant_id, user_id, fact_ref, statement, source_id, source_kind, source_reliability,
             observed_at, valid_from, valid_to, fact_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            'default', 'default', 'fact:bad', 'Bad', 'source', 'manual', 1, 1, 1, null, '{bad',
        );
        db.prepare(`INSERT INTO entities
            (tenant_id, user_id, entity_id, canonical_name, entity_type, confidence, entity_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
            'default', 'default', 'entity:mismatch', 'Mismatch', 'thing', 1, '{"id":"entity:other"}', 1,
        );

        assert.deepEqual(store.load_edges(), []);
        assert.deepEqual(store.load_worlds(), []);
        assert.deepEqual(store.load_entities(), []);
        assert.deepEqual(store.load_grounded_facts(), []);
        assert.equal(store.load_edge('edge:bad'), null);
        assert.equal(store.load_entity('entity:bad'), null);
        assert.equal(store.load_grounded_fact('fact:bad'), null);

        const report = store.check_integrity();
        assert.equal(report.ok, false);
        const expected: Array<[string, string, 'invalid_json' | 'id_mismatch']> = [
            ['hydro_edges', 'edge:bad', 'invalid_json'],
            ['worlds', 'world:bad', 'invalid_json'],
            ['entities', 'entity:bad', 'invalid_json'],
            ['grounded_facts', 'fact:bad', 'invalid_json'],
            ['entities', 'entity:mismatch', 'id_mismatch'],
        ];
        for (const [table, record_id, code] of expected) {
            assert.ok(
                report.issues.some((issue) => issue.table === table && issue.record_id === record_id && issue.code === code),
                `missing runtime issue ${table}/${record_id}/${code}`,
            );
        }
    } finally {
        store.close();
    }
});

test('runtime issue retention is bounded and deduped while integrity remains unhealthy', () => {
    const store = new SqliteStore(':memory:');
    try {
        const insert = store.database.prepare(`INSERT INTO worlds
            (tenant_id, user_id, world_id, parent_world_id, name, zone, content_hash, world_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (let index = 0; index < 200; index++) {
            insert.run('default', 'default', `world:corrupt:${String(index).padStart(3, '0')}`, null, 'Corrupt', 'endocortex', 'hash', '{bad', index);
        }

        assert.deepEqual(store.load_worlds(), []);
        let report = store.check_integrity();
        assert.equal(report.ok, false);
        assert.equal(report.issues.length, 128);
        assert.equal(report.runtime_issue_summary?.retained, 128);
        assert.equal(report.runtime_issue_summary?.total, 200);
        assert.equal(report.runtime_issue_summary?.dropped, 72);
        assert.equal(new Set(report.issues.map((issue) => `${issue.table}:${issue.record_id}:${issue.code}`)).size, 128);

        assert.deepEqual(store.load_worlds(), []);
        report = store.check_integrity();
        assert.equal(report.ok, false);
        assert.equal(report.issues.length, 128);
        assert.equal(report.runtime_issue_summary?.retained, 128);
        assert.equal(report.runtime_issue_summary?.total, 400);
        assert.ok((report.runtime_issue_summary?.dropped ?? 0) >= 72);
    } finally {
        store.close();
    }
});

test('a write open creates the database directory and a read-only open never does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-store-mkdir-'));
    try {
        const store = new SqliteStore(join(dir, 'a/b/longmemory.db'), { tenant_id: 'default', user_id: 'u1' });
        store.close();
        assert.ok(existsSync(join(dir, 'a/b/longmemory.db')), 'a write open creates the missing parent directory');

        assert.throws(() => new SqliteStore(join(dir, 'missing/x.db'), { readonly: true, file_must_exist: true }), /does not exist/);
        assert.ok(!existsSync(join(dir, 'missing')), 'a read-only open creates nothing');

        assert.throws(() => new SqliteStore(join(dir, 'missing/y.db'), { readonly: true, file_must_exist: false }), /does not exist/);
        assert.ok(!existsSync(join(dir, 'missing')));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
