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
*  file  : src/core/import_plan_persistence.test.ts
*  usage : checks that import plans persist sketches incrementally and still roll back
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { public_permission } from './connectors/permission.js';
import type { HydrographImportPlan, planned_node } from './connectors/source_event.js';
import { createMemory } from './create_memory.js';
import { project_memory } from './project/project_memory.js';
import { SqliteStore } from '../stores/sqlite/sqlite_store.js';

const temp_db = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-import-plan-'));
    return { db_path: join(directory, 'memory.db'), remove: () => rmSync(directory, { recursive: true, force: true }) };
};

const release_project = async (db_path: string) => {
    const memory = createMemory({ store: 'sqlite', db_path });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'release', name: 'Release' });
    await manager.createProject({ tenant_id: 'default', project_id: 'release', name: 'Release' });
    for (const text of ['Deploy on Friday after the freeze.', 'The rollback plan is ready.', 'Release notes are drafted.']) {
        await manager.ingestProjectEvent('release', { kind: 'manual_fact', text });
    }
    return memory;
};

const stored_sketches = (db_path: string) => {
    const store = new SqliteStore(db_path, { readonly: true, file_must_exist: true });
    try {
        return store.load_sketch_state('global')?.serialize();
    } finally {
        store.close();
    }
};

test('an import plan appends sketch operations instead of rewriting the snapshot', async () => {
    const { db_path, remove } = temp_db();
    await createMemory({ store: 'sqlite', db_path }).close();
    const reader = new Database(db_path, { readonly: true });
    const snapshot_time = () => (reader.prepare('SELECT updated_at FROM sketch_states').get() as { updated_at: number }).updated_at;
    const before = snapshot_time();

    const written = await release_project(db_path);
    const operations = (reader.prepare('SELECT count(*) AS n FROM sketch_operations').get() as { n: number }).n;
    assert.equal(snapshot_time(), before, 'each import plan rewrote the whole sketch snapshot');
    assert.ok(operations > 0, 'import plans must append the sketch operations they applied');
    reader.close();
    await written.close();
    remove();
});

test('sketches rebuilt from the snapshot and the operation log match the live sketches', async () => {
    const { db_path, remove } = temp_db();
    const memory = await release_project(db_path);
    const replayed = stored_sketches(db_path);
    await memory.close();
    const compacted = stored_sketches(db_path);
    assert.ok(replayed);
    assert.equal(replayed, compacted, 'replaying the operation log must reproduce the sketches the engine held');
    remove();
});

const planned = (key: string, world_key: string, at: number): planned_node => ({
    key, id: `test:${key}`, source_type: 'test', external_id: key, title: key, content: `node ${key}`,
    world_key, zone: 'endocortex', facet: 'semantic', valid_from: at, valid_to: null, observed_at: at, recorded_at: at,
    version: '1', checksum: key, url: null, timestamp_seconds: null, permission: public_permission(), contract: {},
    provenance: { connector_id: 'test', source_type: 'test', external_id: key, url: null, version: '1', checksum: key, recorded_at: at, metadata: {} },
    entities: [], grounding_source: { id: 'test', kind: 'manual', reliability: 0.9 }, metadata: {},
});

const docs_plan = (id: string, nodes: planned_node[], at: number): HydrographImportPlan => ({
    connector_id: 'test', source_type: 'test', sync_item_id: id, recorded_at: at,
    worlds_to_create: [{ key: 'docs', name: 'Docs', parent_key: null, zone: 'endocortex', contracts: {}, metadata: {}, created_at: at }],
    nodes_to_create: nodes,
    edges_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [],
    deletion_or_supersession_actions: [], checksum: id, warnings: [],
});

test('a plan that fails part way leaves the sketch statistics as they were before it', async () => {
    const { db_path, remove } = temp_db();
    const at = Date.UTC(2026, 0, 1);
    const setup = createMemory({ store: 'sqlite', db_path });
    await setup.applyImportPlan(docs_plan('plan-0', [planned('kept', 'docs', at)], at));
    await setup.close();
    const before = stored_sketches(db_path);
    assert.ok(before);

    const memory = createMemory({ store: 'sqlite', db_path });
    const failing = docs_plan('plan-1', [planned('rolled-back', 'docs', at + 1), planned('broken', 'missing-world', at + 1)], at + 1);
    await assert.rejects(memory.applyImportPlan(failing), /unknown world missing-world/);
    // close() saves the live sketch state, so this compares the in-memory statistics too.
    await memory.close();
    assert.equal(stored_sketches(db_path), before,
        'the sketch statistics kept updates from a plan that rolled back, so recall would weigh a memory that does not exist');
    remove();
});

test('after an embedding-dimension change, committed sketch statistics survive an unclean stop', async () => {
    const { db_path, remove } = temp_db();
    const at = Date.UTC(2026, 0, 1);
    const old_dimension = createMemory({ store: 'sqlite', db_path, embedding_dimension: 8 });
    await old_dimension.applyImportPlan(docs_plan('plan-0', [planned('old', 'docs', at)], at));
    await old_dimension.close();

    const new_dimension = createMemory({ store: 'sqlite', db_path, embedding_dimension: 16 });
    await new_dimension.applyImportPlan(docs_plan('plan-1', [planned('new', 'docs', at + 1)], at + 1));
    // Read the store as a restart after a crash would, before close() compacts the operation log.
    const recovered = stored_sketches(db_path);
    assert.ok(recovered, 'the committed sketch statistics could not be recovered without a clean close');
    await new_dimension.close();
    assert.equal(recovered, stored_sketches(db_path), 'the recovered statistics differ from the ones the store held');
    remove();
});

test('a plan that fails part way leaves none of its worlds or nodes behind', async () => {
    const { db_path, remove } = temp_db();
    const memory = createMemory({ store: 'sqlite', db_path });
    const at = Date.UTC(2026, 0, 1);
    const plan: HydrographImportPlan = {
        connector_id: 'test', source_type: 'test', sync_item_id: 'plan-1', recorded_at: at,
        worlds_to_create: [{ key: 'docs', name: 'Docs', parent_key: null, zone: 'endocortex', contracts: {}, metadata: {}, created_at: at }],
        nodes_to_create: [planned('first', 'docs', at), planned('second', 'missing-world', at)],
        edges_to_create: [], entities_to_resolve: [], grounding_refs: [], contracts: [], provenance: [],
        deletion_or_supersession_actions: [], checksum: 'plan-1', warnings: [],
    };
    const worlds_before = (await memory.listWorlds()).length;
    await assert.rejects(memory.applyImportPlan(plan), /unknown world missing-world/);
    assert.equal((await memory.explain('test:first')).node, null, 'the first node of a failed plan stayed in memory');
    assert.equal((await memory.listWorlds()).length, worlds_before, 'the failed plan left its world behind');
    await memory.close();

    const reopened = createMemory({ store: 'sqlite', db_path });
    assert.equal((await reopened.explain('test:first')).node, null, 'the first node of a failed plan was persisted');
    await reopened.close();
    remove();
});
