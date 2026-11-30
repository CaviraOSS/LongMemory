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
 *  file  : src/core/project/project_memory.test.ts
 *  usage : verifies project hierarchies are never created from a read path
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { public_permission } from '../connectors/permission.js';
import type { SourceDocument } from '../connectors/source_document.js';
import { createMemory } from '../create_memory.js';
import { project_memory } from './project_memory.js';
import { project_state, type project_event } from './project_state.js';

// better-sqlite3 refuses `readonly` on a temporary database, so the read-only store has to be a
// file that already exists; the guard is what must stop the write, not the store error.
test('readonly createProject never writes a missing hierarchy', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-project-memory-'));
    const db_path = join(directory, 'memory.db');
    await createMemory({ store: 'sqlite', db_path }).close();
    const memory = createMemory({ store: 'sqlite', db_path, readonly: true });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'missing', name: 'Missing', readonly: true });
    const worlds_before = await memory.listWorlds();
    await assert.rejects(
        manager.createProject({ tenant_id: 'default', project_id: 'missing', name: 'Missing' }),
        /read-only|project_not_found/,
    );
    const worlds_after = await memory.listWorlds();
    assert.equal(worlds_after.length, worlds_before.length);
    assert.equal(worlds_after.filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await memory.close();
    rmSync(directory, { recursive: true, force: true });
});

test('openProject hydrates an existing hierarchy without writing', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-project-memory-open-'));
    const db_path = join(directory, 'memory.db');
    const writable = createMemory({ store: 'sqlite', db_path });
    const writer = new project_memory({ memory: writable, tenant_id: 'default', project_id: 'release', name: 'Release' });
    await writer.createProject({ tenant_id: 'default', project_id: 'release', name: 'Release' });
    const worlds_before = await writable.listWorlds();
    await writable.close();

    const memory = createMemory({ store: 'sqlite', db_path, readonly: true });
    const reader = new project_memory({ memory, tenant_id: 'default', project_id: 'release', name: 'Release', readonly: true });
    const project = await reader.openProject({ tenant_id: 'default', project_id: 'release', name: 'Release' });

    assert.equal(project.project_id, 'release');
    assert.ok(project.root_world_id.length > 0);
    assert.equal(project.name, 'Release');
    assert.equal(reader.getProject('release').root_world_id, project.root_world_id);
    assert.equal((await memory.listWorlds()).length, worlds_before.length);
    await memory.close();
    rmSync(directory, { recursive: true, force: true });
});

test('openProject refuses a missing hierarchy without creating worlds', async () => {
    const memory = createMemory({ store: 'sqlite', db_path: ':memory:' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'absent', name: 'Absent' });
    await assert.rejects(
        manager.openProject({ tenant_id: 'default', project_id: 'absent', name: 'Absent' }),
        /does not exist/,
    );
    assert.equal((await memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await memory.close();
});

// Project event ids hash the event and its time, so an identical event in the same millisecond
// plans the node the first one created. Repeating it must return that node, not fail.
test('an identical project event in the same millisecond returns the existing node', async () => {
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'release', name: 'Release' });
    await manager.createProject({ tenant_id: 'default', project_id: 'release', name: 'Release' });
    const at = 1_790_000_000_000;
    for (const kind of ['manual_fact', 'decision'] as const) {
        const event = { kind, text: `Ship the ${kind} release on Friday.`, topic: `${kind} release day`, at };
        const first = await manager.ingestProjectEvent('release', event);
        const status = (await memory.explain(first)).node?.state.status;
        const repeat = await manager.ingestProjectEvent('release', event);
        assert.equal(repeat, first, `the repeated ${kind} event should return the node the first one created`);
        const explanation = await memory.explain(first);
        assert.equal(explanation.node?.state.status, status, `a repeated ${kind} event must leave its node's status alone`);
        const self_edges = explanation.outgoing_edges.filter((edge) => edge.to === first).map((edge) => edge.type);
        assert.deepEqual(self_edges, [], `a repeated ${kind} event must not supersede its own node`);
    }
    await memory.close();
});

type task_status = NonNullable<project_event['status']>;
const task_statuses: readonly task_status[] = ['open', 'active', 'blocked', 'completed', 'resolved', 'stale'];

// One walk through the task statuses that makes every change from one status to another exactly
// once (an Eulerian circuit of the complete directed graph on the statuses), starting at open.
const every_status_change = (): task_status[] => {
    const unused = new Map(task_statuses.map((status) => [status, task_statuses.filter((other) => other !== status)]));
    const path: task_status[] = [task_statuses[0]];
    const walk: task_status[] = [];
    while (path.length) {
        const next = unused.get(path[path.length - 1])?.shift();
        if (next) path.push(next);
        else walk.push(...path.splice(-1));
    }
    return walk.reverse();
};

test('the project summary an ingest keeps equals the summary a replay of the same events builds', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const writer = new project_memory({ memory, ...config });
    await writer.createProject(config);
    let at = 1_790_000_000_000;
    const write = (event: project_event) => writer.ingestProjectEvent('release', { ...event, at: at++ });

    const walk = every_status_change();
    assert.equal(walk.length, task_statuses.length * (task_statuses.length - 1) + 1);
    for (const status of walk) await write({ kind: 'task', text: 'Ship v2', topic: 'Ship v2', status });
    for (const status of task_statuses) await write({ kind: 'task', text: `Start ${status}`, topic: `Start ${status}`, status });
    for (const status of ['completed', 'resolved', 'stale'] as const) {
        await write({ kind: 'task', text: `Finish ${status}`, topic: `Finish ${status}`, status: 'open' });
        await write({ kind: 'task', text: `Finish ${status}`, topic: `Finish ${status}`, status });
    }
    await write({ kind: 'task', text: 'Write docs', topic: 'Write docs', status: 'open' });
    await write({ kind: 'task', text: 'Write docs', topic: 'Write docs', status: 'completed', replace_current: false });
    await write({ kind: 'decision', text: 'Use SQLite.', topic: 'database' });
    await write({ kind: 'decision', text: 'Use Postgres.', topic: 'database' });

    const { created_at: _created, updated_at: _updated, ...kept } = writer.getProject('release');
    assert.deepEqual(kept.open_tasks, ['Ship v2', 'Start open', 'Start active', 'Start blocked'], 'a finished task must leave the open tasks');
    assert.deepEqual(kept.current_decisions, ['Use Postgres.'], 'a replaced decision must leave the current decisions');

    const reader = new project_memory({ memory, ...config });
    const { created_at: _rebuilt_created, updated_at: _rebuilt_updated, ...rebuilt } = await reader.openProject(config);
    assert.deepEqual(kept, rebuilt, 'the summary kept across ingests must equal the one a replay of the store builds');
    await memory.close();
});

// Three documents for the docs connector, so every sync maps three import plans.
const release_documents: SourceDocument[] = [1, 2, 3].map((index) => ({
    id: `release-note-${index}`, source_type: 'document', external_id: `release-note-${index}`, url: null, title: `Release note ${index}`, author: null,
    created_at: 1_790_000_000_000, updated_at: 1_790_000_000_000, fetched_at: 1_790_000_000_000,
    content: `# Release note ${index}\n\nThe release ships feature ${index}.\n`, metadata: {}, permissions: public_permission(), version: '1', checksum: `release-note-${index}-v1`,
}));

// A dry run maps every document again and never advances the cursor, so each one returns all
// three plans; the project state, kept for the life of a server, must not keep each of them.
test('repeated syncs of a connector keep only its latest report, without plans, in the project state', async (t) => {
    const recorded = t.mock.method(project_state.prototype, 'record');
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);
    await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Ship monthly.', topic: 'cadence' });
    await manager.linkSourceToProject('release', { connector_id: 'docs', config: { documents: release_documents } });

    const reports = [];
    for (let sync = 0; sync < 5; sync++) reports.push(await manager.syncProjectSource('release', 'docs', { dry_run: true, now: () => 1_790_000_100_000 + sync }));
    assert.deepEqual(reports.map((report) => report.plans.length), [3, 3, 3, 3, 3], 'each sync must still return the plans it mapped');

    const states = [...new Set(recorded.mock.calls.map((call) => call.this))].filter((state) => state instanceof project_state);
    assert.equal(states.length, 1, 'the manager keeps one state for the project');
    const kept = states[0].sync_reports;
    assert.deepEqual(kept.map((report) => ({ connector_id: report.connector_id, plans: report.plans.length })), [{ connector_id: 'docs', plans: 0 }],
        'the state must keep one report for the connector, without its plans');
    assert.equal(kept[0].started_at, reports[4].started_at, 'the report kept is the latest one');
    await memory.close();
});
