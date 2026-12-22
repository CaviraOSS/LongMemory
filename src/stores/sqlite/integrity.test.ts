import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createMemory } from '../../core/create_memory.js';
import { SqliteStore } from './sqlite_store.js';

const with_populated_db = async (prepare: (db: Database.Database, node_id: string) => void, verify: (report: ReturnType<SqliteStore['check_integrity']>) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-integrity-'));
    const db_path = join(dir, 'memory.db');
    const memory = createMemory({ store: 'sqlite', db_path });
    try {
        await memory.ingest({ id: 'node:valid', user_id: 'u', text: 'A valid durable memory.', at: 100 });
    } finally {
        await memory.close();
    }
    const db = new Database(db_path);
    try {
        prepare(db, 'node:valid');
    } finally {
        db.close();
    }
    const store = new SqliteStore(db_path);
    try {
        verify(store.startup_integrity_report);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
};

test('startup integrity reports a node whose stored content no longer matches its hash', async () => {
    await with_populated_db((db) => {
        const row = db.prepare('SELECT node_json FROM hydro_nodes WHERE node_id = ?').get('node:valid') as { node_json: string };
        const node = JSON.parse(row.node_json) as { content: { raw: string } };
        node.content.raw = `${node.content.raw} (tampered)`;
        db.prepare('UPDATE hydro_nodes SET node_json = ? WHERE node_id = ?').run(JSON.stringify(node), 'node:valid');
    }, (report) => {
        assert.equal(report.ok, false);
        assert.equal(report.checked_nodes, 1);
        assert.ok(report.issues.some((issue) => issue.code === 'hash_mismatch' && issue.record_id === 'node:valid'));
    });
});

test('startup integrity reports a node payload whose id disagrees with its indexed id', async () => {
    await with_populated_db((db) => {
        const row = db.prepare('SELECT node_json FROM hydro_nodes WHERE node_id = ?').get('node:valid') as { node_json: string };
        const node = JSON.parse(row.node_json) as { id: string };
        node.id = 'node:other';
        db.prepare('UPDATE hydro_nodes SET node_json = ? WHERE node_id = ?').run(JSON.stringify(node), 'node:valid');
    }, (report) => {
        assert.equal(report.ok, false);
        assert.ok(report.issues.some((issue) => issue.code === 'id_mismatch' && issue.record_id === 'node:valid'));
    });
});

test('startup integrity reports dangling edge endpoints', async () => {
    await with_populated_db((db) => {
        db.prepare(`INSERT INTO hydro_edges
            (tenant_id, user_id, edge_id, from_id, to_id, edge_type, confidence, weight,
             valid_from, valid_to, observed_at, recorded_at, handler, edge_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            'default', 'default', 'edge:dangling', 'node:missing-from', 'node:valid', 'supports',
            0.9, 1, 1, null, 1, 1, null,
            JSON.stringify({ id: 'edge:dangling', from: 'node:missing-from', to: 'node:valid', type: 'supports' }),
        );
    }, (report) => {
        assert.equal(report.ok, false);
        assert.equal(report.checked_edges, 1);
        assert.ok(report.issues.some((issue) => issue.code === 'dangling_edge' && issue.record_id === 'edge:dangling'));
    });
});

test('startup integrity reports an unreadable serialized sketch', async () => {
    await with_populated_db((db) => {
        db.prepare(`INSERT INTO sketch_states
            (tenant_id, user_id, sketch_key, sketch_kind, state_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)`).run('default', 'default', 'broken', 'unknown', '{"kind":"not-a-sketch"}', 1);
    }, (report) => {
        assert.equal(report.ok, false);
        assert.equal(report.checked_sketches, 2);
        assert.ok(report.issues.some((issue) => issue.code === 'invalid_sketch' && issue.record_id === 'broken'));
    });
});

test('startup_integrity_check false skips checks even when the database is corrupt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-integrity-disabled-'));
    const db_path = join(dir, 'memory.db');
    const memory = createMemory({ store: 'sqlite', db_path });
    try {
        await memory.ingest({ id: 'node:valid', user_id: 'u', text: 'A valid durable memory.', at: 100 });
    } finally {
        await memory.close();
    }
    const db = new Database(db_path);
    try {
        const row = db.prepare('SELECT node_json FROM hydro_nodes WHERE node_id = ?').get('node:valid') as { node_json: string };
        const node = JSON.parse(row.node_json) as { content: { raw: string } };
        node.content.raw = 'tampered';
        db.prepare('UPDATE hydro_nodes SET node_json = ? WHERE node_id = ?').run(JSON.stringify(node), 'node:valid');
    } finally {
        db.close();
    }
    try {
        const checked = new SqliteStore(db_path);
        assert.equal(checked.startup_integrity_report.ok, false);
        checked.close();
        const skipped = new SqliteStore(db_path, { startup_integrity_check: false });
        assert.deepEqual(skipped.startup_integrity_report, {
            ok: true, checked_nodes: 0, checked_edges: 0, checked_sketches: 0, issues: [],
        });
        skipped.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
