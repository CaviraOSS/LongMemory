import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { local_file_connector } from '../../connectors/local/local_file_connector.js';
import { markdown_connector } from '../../connectors/local/markdown_connector.js';
import { github_connector } from '../../connectors/github/github_connector.js';
import type { source_adapter } from '../../connectors/transports/types.js';
import { createMemory } from '../create_memory.js';
import { sync_connector } from './connector_ingest.js';

test('unchanged local content skips fetching and extraction during incremental sync', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-delta-'));
    const memory = createMemory({ store: 'memory' });
    const connector = new local_file_connector({ root });
    const original = connector.fetchSource.bind(connector);
    let fetches = 0;
    connector.fetchSource = async (ref) => { fetches++; return original(ref); };
    try {
        writeFileSync(join(root, 'notes.md'), '# Release\nVerify artifacts.');
        const first = await sync_connector(connector, memory);
        assert.equal(first.created, 1);
        assert.equal(fetches, 1);
        const second = await sync_connector(connector, memory);
        assert.equal(second.unchanged, 1);
        assert.equal(fetches, 1);
        utimesSync(join(root, 'notes.md'), new Date(100000), new Date(100000));
        assert.equal((await sync_connector(connector, memory)).unchanged, 1);
        assert.equal(fetches, 1);
        writeFileSync(join(root, 'notes.md'), '# Release\nVerify signatures.');
        const third = await sync_connector(connector, memory);
        assert.equal(third.updated, 1);
        assert.equal(fetches, 2);
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('permission changes force a reimport even when file bytes do not change', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-delta-permission-'));
    const memory = createMemory({ store: 'memory' });
    const connector = new local_file_connector({ root });
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes\nSensitive details.');
        assert.equal((await sync_connector(connector, memory)).created, 1);
        await connector.connect({ permission: { scope: 'user_only', user_ids: ['alice'], team_ids: [], project_ids: [], source_id: null } });
        const report = await sync_connector(connector, memory);
        assert.equal(report.updated, 1);
        assert.deepEqual(report.failures, []);
        const imported = await memory.explain(report.node_ids[0]);
        assert.equal(imported.node?.contract.source_permission?.scope, 'user_only');
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('editing one markdown section does not re-embed unchanged sections', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-section-delta-'));
    const embedded: string[] = [];
    const memory = createMemory({ store: 'memory', embedding_cache_size: 0, embedding_provider: async (text) => { embedded.push(text); return [1, 0]; } });
    const connector = new local_file_connector({ root });
    try {
        const path = join(root, 'notes.md');
        writeFileSync(path, '# Alpha\nKeep this unchanged.\n# Beta\nOld content.');
        const initial = await sync_connector(connector, memory);
        assert.equal(initial.failures.length, 0);
        const originalAlpha = (await Promise.all(initial.node_ids.map((id) => memory.explain(id)))).find((entry) => entry.node?.content.raw.includes('Keep this unchanged.'))!.node!.id;
        embedded.length = 0;
        writeFileSync(path, '# Alpha\nKeep this unchanged.\n# Beta\nNew content.');
        const report = await sync_connector(connector, memory);
        assert.deepEqual(report.failures, []);
        assert.equal(embedded.some((text) => text.includes('Keep this unchanged.')), false);
        assert.equal(embedded.some((text) => text.includes('New content.')), true);
        assert.equal((await memory.explain(originalAlpha)).node?.state.status, 'active');
        assert.ok(report.cursor.items['notes.md'].node_ids.includes(originalAlpha));
        writeFileSync(path, '# Beta\nNew content.');
        assert.deepEqual((await sync_connector(connector, memory)).failures, []);
        assert.equal((await memory.explain(originalAlpha)).node?.state.status, 'superseded');
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('incremental cursor survives a SQLite memory restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-cursor-source-'));
    const database = mkdtempSync(join(tmpdir(), 'lm-cursor-db-'));
    const db_path = join(database, 'memory.db');
    let memory = createMemory({ store: 'sqlite', db_path });
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes\nPersist the cursor.');
        assert.equal((await sync_connector(new local_file_connector({ root }), memory)).created, 1);
        await memory.close();
        memory = createMemory({ store: 'sqlite', db_path });
        const connector = new local_file_connector({ root });
        const original = connector.fetchSource.bind(connector);
        let fetches = 0;
        connector.fetchSource = async (ref) => { fetches++; return original(ref); };
        const report = await sync_connector(connector, memory);
        assert.equal(report.unchanged, 1);
        assert.equal(fetches, 0);
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); rmSync(database, { recursive: true, force: true }); }
});

test('a cursor save failure does not lose ids of nodes already imported', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-cursor-failure-'));
    const memory = createMemory({ store: 'memory' });
    const connector = new local_file_connector({ root });
    const save = memory.setConnectorCursor!.bind(memory);
    let first = true;
    memory.setConnectorCursor = async (key, cursor) => {
        if (first) { first = false; throw new Error('temporary cursor failure'); }
        await save(key, cursor);
    };
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes\nKeep this memory.');
        const report = await sync_connector(connector, memory);
        assert.deepEqual(report.failures, []);
        assert.ok(report.cursor.items['notes.md'].node_ids.length > 0);
        writeFileSync(join(root, 'notes.md'), '# Notes\nChanged memory.');
        const update = await sync_connector(connector, memory);
        assert.deepEqual(update.failures, []);
        assert.equal((await memory.explain(report.cursor.items['notes.md'].node_ids[0])).node?.state.status, 'superseded');
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('different cursor namespaces do not reuse the connector local cursor', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-cursor-namespace-'));
    const memory = createMemory({ store: 'memory' });
    const connector = new local_file_connector({ root });
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes\nIndependent namespaces.');
        assert.equal((await sync_connector(connector, memory, { cursor_key: 'project:first' })).created, 1);
        const second = await sync_connector(connector, memory, { cursor_key: 'project:second' });
        assert.equal(second.created, 1);
        assert.equal(second.unchanged, 0);
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a later sync recovers node ids after all cursor saves fail', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-cursor-recovery-'));
    const memory = createMemory({ store: 'memory' });
    const connector = new local_file_connector({ root });
    const save = memory.setConnectorCursor!.bind(memory);
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes\nRecover this import.');
        memory.setConnectorCursor = async () => { throw new Error('cursor unavailable'); };
        const failed = await sync_connector(connector, memory, { retry_failed: 0 });
        assert.equal(failed.failures.length, 1);
        memory.setConnectorCursor = save;
        const retried = await sync_connector(connector, memory, { retry_failed: 0 });
        assert.deepEqual(retried.failures, []);
        assert.ok(retried.cursor.items['notes.md'].node_ids.length > 0);
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a paged filesystem scan visits every page before reporting deletions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-cursor-pages-'));
    const memory = createMemory({ store: 'memory' });
    const connector = new local_file_connector({ root });
    try {
        writeFileSync(join(root, 'a.md'), '# A\nFirst');
        writeFileSync(join(root, 'b.md'), '# B\nSecond');
        const first = await sync_connector(connector, memory);
        assert.equal(first.created, 2);
        const events = [];
        for await (const event of connector.sync({ mode: 'incremental', cursor: first.cursor, limit: 1 })) events.push(event);
        assert.deepEqual(events.map((event) => [event.external_id, event.event]), [['a.md', 'unchanged'], ['b.md', 'unchanged']]);
    } finally { await memory.close(); rmSync(root, { recursive: true, force: true }); }
});

test('markdown sync preserves its file type filter while paging', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-markdown-sync-'));
    const connector = new markdown_connector({ root });
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes');
        writeFileSync(join(root, 'secret.txt'), 'not a markdown document');
        const events = [];
        for await (const event of connector.sync({ mode: 'incremental', cursor: null, limit: 1 })) events.push(event);
        assert.deepEqual(events.map((event) => event.external_id), ['notes.md']);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test('github sync lists the repository, files, issues, pull requests and commits', async () => {
    const connector = new github_connector({ owner: 'owner', repo: 'repo' });
    const adapter = (connector as unknown as { adapter: source_adapter }).adapter;
    const seen: string[] = [];
    connector.connect = async () => {};
    adapter.list = async (query) => { seen.push(...query?.kinds ?? []); return { items: [], next_cursor: null, total: 0, metadata: {} }; };
    for await (const _event of connector.sync({ mode: 'incremental', cursor: null })) { /* no documents */ }
    for (const kind of ['repository', 'file', 'issue', 'pull_request', 'commit']) assert.ok(seen.includes(kind), `missing ${kind}`);
});

test('github cursor namespaces distinguish repositories, refs and hosts', () => {
    const first = new github_connector({ owner: 'a', repo: 'one', ref: 'main' });
    const second = new github_connector({ owner: 'a', repo: 'two', ref: 'main' });
    const otherRef = new github_connector({ owner: 'a', repo: 'one', ref: 'next' });
    const otherHost = new github_connector({ owner: 'a', repo: 'one', ref: 'main', base_url: 'https://github.example/api' });
    assert.notEqual(first.cursor_key, second.cursor_key);
    assert.notEqual(first.cursor_key, otherRef.cursor_key);
    assert.notEqual(first.cursor_key, otherHost.cursor_key);
});

test('overlapping syncs of the same source read and advance the cursor in order', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lm-sync-overlap-'));
    const memory = createMemory({ store: 'memory' });
    const first = new local_file_connector({ root });
    const second = new local_file_connector({ root });
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const map = first.mapToHydrograph.bind(first);
    first.mapToHydrograph = async (...args) => { started(); await waiting; return map(...args); };
    try {
        writeFileSync(join(root, 'notes.md'), '# Notes\nOne source.');
        const a = sync_connector(first, memory);
        await entered;
        const b = sync_connector(second, memory);
        await new Promise<void>((resolve) => setImmediate(resolve));
        release();
        const [one, two] = await Promise.all([a, b]);
        assert.equal(one.created, 1);
        assert.equal(two.unchanged, 1);
        assert.deepEqual(one.failures, []);
        assert.deepEqual(two.failures, []);
        assert.ok(two.cursor.items['notes.md'].node_ids.length > 0);
    } finally { release(); await memory.close(); rmSync(root, { recursive: true, force: true }); }
});
