import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { apply_migrations, migrations } from './migrations.js';

const seeded_db = (version: number): Database.Database => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE IF NOT EXISTS migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
    )`);
    const insert = db.prepare('INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)');
    for (const migration of migrations()) {
        if (migration.version > version) break;
        db.exec(migration.sql);
        insert.run(migration.version, migration.name, 1);
    }
    return db;
};

const insert_world = (db: Database.Database, world_id: string, node_refs: string[], edge_refs: string[], raw?: string): void => {
    db.prepare(`INSERT INTO worlds
        (tenant_id, user_id, world_id, parent_world_id, name, zone, content_hash, world_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        'default', 'default', world_id, null, world_id, 'mixed', `hash:${world_id}`,
        raw ?? JSON.stringify({ id: world_id, name: world_id, node_refs, edge_refs }), 10,
    );
};

const applied_versions = (db: Database.Database): number[] =>
    (db.prepare('SELECT version FROM migrations ORDER BY version').all() as Array<{ version: number }>).map((row) => row.version);

test('migration upgrade moves populated v1 world references into normalized tables and is idempotent', () => {
    const db = seeded_db(1);
    try {
        insert_world(db, 'world:one', ['node:a', 'node:b'], ['edge:a']);
        const applied = apply_migrations(db, 100);
        const latest = Math.max(...migrations().map((migration) => migration.version));
        assert.deepEqual(applied, migrations().filter((migration) => migration.version > 1).map((migration) => migration.version));
        assert.equal(Math.max(...applied_versions(db)), latest);

        const world = db.prepare('SELECT world_json FROM worlds WHERE world_id = ?').get('world:one') as { world_json: string };
        const parsed = JSON.parse(world.world_json) as { node_refs: string[]; edge_refs: string[] };
        assert.deepEqual(parsed.node_refs, []);
        assert.deepEqual(parsed.edge_refs, []);
        assert.deepEqual(
            db.prepare('SELECT node_id FROM world_node_refs WHERE world_id = ? ORDER BY node_id').all('world:one'),
            [{ node_id: 'node:a' }, { node_id: 'node:b' }],
        );
        assert.deepEqual(
            db.prepare('SELECT edge_id FROM world_edge_refs WHERE world_id = ?').all('world:one'),
            [{ edge_id: 'edge:a' }],
        );
        assert.deepEqual(apply_migrations(db, 200), []);
    } finally {
        db.close();
    }
});

test('migration upgrade from a populated v2 database normalizes world references and reruns as a no-op', () => {
    const db = seeded_db(2);
    try {
        insert_world(db, 'world:two', ['node:x'], ['edge:x']);
        const applied = apply_migrations(db, 100);
        assert.ok(applied.includes(3));
        const world = db.prepare('SELECT world_json FROM worlds WHERE world_id = ?').get('world:two') as { world_json: string };
        const parsed = JSON.parse(world.world_json) as { node_refs: string[]; edge_refs: string[] };
        assert.deepEqual(parsed.node_refs, []);
        assert.deepEqual(parsed.edge_refs, []);
        assert.deepEqual(apply_migrations(db, 200), []);
    } finally {
        db.close();
    }
});

test('a failing migration rolls back the normalized tables, world updates and version record', () => {
    const db = seeded_db(2);
    try {
        insert_world(db, 'world:valid', ['node:a'], ['edge:a']);
        insert_world(db, 'world:broken', [], [], '{not-json');
        assert.throws(() => apply_migrations(db, 100), /malformed JSON/i);
        assert.deepEqual(applied_versions(db), [1, 2]);
        const world = db.prepare('SELECT world_json FROM worlds WHERE world_id = ?').get('world:valid') as { world_json: string };
        assert.deepEqual((JSON.parse(world.world_json) as { node_refs: string[] }).node_refs, ['node:a']);
        assert.deepEqual(
            db.prepare('SELECT node_id FROM world_node_refs WHERE world_id = ?').all('world:valid'),
            [],
            'the failing migration left normalized node references behind',
        );
        assert.deepEqual(
            db.prepare('SELECT edge_id FROM world_edge_refs WHERE world_id = ?').all('world:valid'),
            [],
            'the failing migration left normalized edge references behind',
        );
    } finally {
        db.close();
    }
});

test('migration 8 handles malformed node JSON, populates counters, drops legacy schema, and is idempotent', () => {
    const db = seeded_db(7);
    try {
        db.exec(`DROP TRIGGER IF EXISTS enforce_space_quota_insert;
            DROP TRIGGER IF EXISTS enforce_space_quota_update;`);
        const insert = db.prepare(`INSERT INTO hydro_nodes (
            tenant_id, user_id, node_id, content_hash, content_json, facets_json, node_json,
            world_id, parent_world_id, zone, status, confidence, salience,
            valid_from, valid_to, observed_at, recorded_at, superseded_at,
            grounding_ref, grounding_score, requires_grounding, use_for_reasoning, source_required
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        const add = (node_id: string, node_json: string) => insert.run(
            'default', 'default', node_id, `hash:${node_id}`, '{}', '{}', node_json,
            'world:test', null, 'endocortex', 'active', 1, 0.5,
            1, null, 1, 1, null,
            null, 0, 0, 1, 0,
        );
        add('node:embedded', JSON.stringify({ id: 'node:embedded', vectors: { semantic: [0.1, 0.2] } }));
        add('node:plain', JSON.stringify({ id: 'node:plain', vectors: { semantic: null } }));
        add('node:corrupt', '{not-json');
        assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_contracts'").get());

        const applied = apply_migrations(db, 100);
        assert.ok(applied.includes(8));
        const columns = new Set((db.prepare('PRAGMA table_info(hydro_nodes)').all() as Array<{ name: string }>).map((column) => column.name));
        assert.ok(columns.has('has_embedding'));
        assert.ok(!columns.has('content_json'));
        assert.ok(!columns.has('facets_json'));
        assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_contracts'").get(), undefined);
        assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_nodes_embedding'").get());
        assert.deepEqual(
            db.prepare('SELECT node_id, has_embedding FROM hydro_nodes ORDER BY node_id').all(),
            [
                { node_id: 'node:corrupt', has_embedding: 0 },
                { node_id: 'node:embedded', has_embedding: 1 },
                { node_id: 'node:plain', has_embedding: 0 },
            ],
        );
        assert.deepEqual(
            db.prepare('SELECT tenant_id, user_id, memories, embeddings FROM space_usage').all(),
            [{ tenant_id: 'default', user_id: 'default', memories: 3, embeddings: 1 }],
        );
        assert.deepEqual(apply_migrations(db, 200), []);
        assert.equal((db.prepare('SELECT count(*) AS count FROM hydro_nodes').get() as { count: number }).count, 3);
    } finally {
        db.close();
    }
});
