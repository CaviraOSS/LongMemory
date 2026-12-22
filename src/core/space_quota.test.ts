import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory } from './create_memory.js';
import { local_file_connector } from '../connectors/local/local_file_connector.js';
import { sync_connector } from './connectors/connector_ingest.js';

test('space quotas persist and reject excess memory without leaving a ghost node', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-quotas-'));
    const db_path = join(dir, 'memory.db');
    let memory = createMemory({ store: 'sqlite', db_path, user_id: 'team:one' });
    try {
        await memory.setSpaceQuota({ memories: 1, embeddings: null });
        await memory.ingest({ id: 'one', user_id: 'alice', text: 'one unique memory' });
        await assert.rejects(memory.ingest({ id: 'two', user_id: 'alice', text: 'second unique memory' }), /memory quota exceeded/);
        assert.equal((await memory.explain('two')).node, null);
        assert.equal((await memory.getStats()).nodes, 1);
        const other = createMemory({ store: 'sqlite', db_path, user_id: 'team:two' });
        try { await other.ingest({ id: 'other', user_id: 'alice', text: 'other space' }); } finally { await other.close(); }
        await memory.close();
        memory = createMemory({ store: 'sqlite', db_path, user_id: 'team:one' });
        assert.deepEqual(await memory.getSpaceQuota(), { memories: 1, embeddings: null, used_memories: 1, used_embeddings: 1 });
        await memory.setSpaceQuota({ memories: null, embeddings: null });
        await memory.ingest({ id: 'two', user_id: 'alice', text: 'second unique memory' });
        assert.equal((await memory.getStats()).nodes, 2);
    } finally { await memory.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('embedding quota rejects excess stored semantic vectors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-embedding-quota-'));
    const memory = createMemory({ store: 'sqlite', db_path: join(dir, 'memory.db') });
    try {
        await memory.setSpaceQuota({ memories: null, embeddings: 1 });
        await memory.ingest({ id: 'one', user_id: 'alice', text: 'first vector' });
        await assert.rejects(memory.ingest({ id: 'two', user_id: 'alice', text: 'second vector' }), /embedding quota exceeded/);
        assert.equal((await memory.getStats()).nodes, 1);
    } finally { await memory.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a quota rejection rolls back a multi-node connector import and can be retried', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-connector-quota-'));
    const root = join(dir, 'source');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(root);
    writeFileSync(join(root, 'notes.md'), '# First\nOne.\n# Second\nTwo.');
    const memory = createMemory({ store: 'sqlite', db_path: join(dir, 'memory.db') });
    const connector = new local_file_connector({ root });
    try {
        await memory.setSpaceQuota({ memories: 1, embeddings: null });
        const failed = await sync_connector(connector, memory, { retry_failed: 0 });
        assert.equal(failed.failures.length, 1);
        assert.match(failed.failures[0].message, /memory quota exceeded/);
        assert.equal((await memory.getStats()).nodes, 0);
        assert.equal((await memory.getSpaceQuota()).used_memories, 0);
        const rejected = await memory.explain(failed.plans[0].nodes_to_create[0].id);
        assert.equal(rejected.node, null);
        assert.equal(rejected.ingest, null);
        await memory.setSpaceQuota({ memories: 10, embeddings: null });
        const retried = await sync_connector(connector, memory, { retry_failed: 0 });
        assert.deepEqual(retried.failures, []);
        assert.ok((await memory.getStats()).nodes > 1);
    } finally { await memory.close(); rmSync(dir, { recursive: true, force: true }); }
});
