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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { default_connector_registry } from '../../connectors/registry.js';
import { ConnectorRegistry } from '../connectors/connector_registry.js';
import { public_permission } from '../connectors/permission.js';
import type { SourceDocument } from '../connectors/source_document.js';
import { createMemory, type long_memory } from '../create_memory.js';
import { count_tokens } from '../recall/context_builder.js';
import type { memory_asset_input } from './project_assets.js';
import { project_memory } from './project_memory.js';
import type { project_skill_input } from './project_skills.js';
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
        { message: /^project hierarchy does not exist and the memory is read-only: missing$/ },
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

test('a same-id event with a conflicting update is rejected before it can supersede its node', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lm-proj-conflict-'));
    const db_path = join(dir, 'memory.db');
    try {
        const at = 1_790_000_000_000;
        const open = {
            id: 'deploy-once', kind: 'task' as const, text: 'Deploy', topic: 'Deploy', status: 'open' as const,
            source_id: 'ci-bot', metadata: { scheduled_for: new Date('2026-11-30T12:00:00.000Z') }, at,
        };
        const first_memory = createMemory({ store: 'sqlite', db_path });
        const first_manager = new project_memory({ memory: first_memory, tenant_id: 'default', project_id: 'release', name: 'Release' });
        await first_manager.createProject({ tenant_id: 'default', project_id: 'release', name: 'Release', created_at: at - 1_000 });
        const first = await first_manager.ingestProjectEvent('release', open);
        await first_memory.close();

        // Reopen from SQLite (where Date metadata round-trips as an ISO string) and retry the exact event.
        const memory = createMemory({ store: 'sqlite', db_path });
        const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'release', name: 'Release' });
        await manager.openProject({ tenant_id: 'default', project_id: 'release', name: 'Release', created_at: at - 1_000 });
        assert.equal(await manager.ingestProjectEvent('release', open), first, 'Date metadata must still match after SQLite restart');
        await assert.rejects(manager.ingestProjectEvent('release', { ...open, status: 'completed' }), /conflicts with existing memory/);
        await assert.rejects(manager.ingestProjectEvent('release', { ...open, source_id: 'other-bot' }), /conflicts with existing memory/);
        const node = (await memory.explain(first)).node;
        assert.equal(node?.state.status, 'active', 'a rejected update must leave its node active');
        assert.equal(node?.temporal.superseded_at, null, 'a rejected update must not supersede its node');
        assert.deepEqual(manager.getProject('release').open_tasks, ['Deploy']);
        assert.equal(manager.getProject('release').updated_at, at);
        await memory.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('replaying an older exact event does not supersede the newer node that replaced it', async () => {
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'release', name: 'Release' });
    const at = 1_790_000_000_000;
    await manager.createProject({ tenant_id: 'default', project_id: 'release', name: 'Release', created_at: at - 1_000 });
    const older = { id: 'deploy-1', kind: 'task' as const, text: 'Deploy', topic: 'Deploy', status: 'open' as const, at };
    const first = await manager.ingestProjectEvent('release', older);
    const newer = await manager.ingestProjectEvent('release', { ...older, id: 'deploy-2', status: 'completed', at: at + 1 });
    assert.equal(await manager.ingestProjectEvent('release', older), first, 'an exact replay must reuse its node');
    const newer_node = (await memory.explain(newer)).node;
    assert.equal(newer_node?.state.status, 'active');
    assert.equal(newer_node?.temporal.superseded_at, null, 'an older replay must not supersede the newer node');
    assert.deepEqual(manager.getProject('release').open_tasks, []);
    assert.equal(manager.getProject('release').updated_at, at + 1, 'an older replay must not move updated_at back');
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

test('finishing one topic keeps identical text that another active topic still carries', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const writer = new project_memory({ memory, ...config });
    await writer.createProject(config);
    let at = 1_790_000_000_000;
    const write = (event: project_event) => writer.ingestProjectEvent('release', { ...event, at: at++ });

    await write({ kind: 'decision', text: 'Deploy', topic: 'd-deploy' });
    await write({ kind: 'task', text: 'Deploy', topic: 't1', status: 'open' });
    await write({ kind: 'task', text: 'Deploy', topic: 't2', status: 'open' });
    await write({ kind: 'task', text: 'Deploy', topic: 't1', status: 'completed' });
    assert.deepEqual(writer.getProject('release').open_tasks, ['Deploy'], 't2 still carries the text');
    await write({ kind: 'task', text: 'Deploy', topic: 't2', status: 'completed' });
    assert.deepEqual(writer.getProject('release').open_tasks, [], 'a decision with the same text must not keep open_tasks populated');

    await write({ kind: 'decision', text: 'Shared', topic: 'd1' });
    await write({ kind: 'decision', text: 'Shared', topic: 'd2' });
    await write({ kind: 'decision', text: 'Changed', topic: 'd1' });
    assert.deepEqual(writer.getProject('release').current_decisions, ['Deploy', 'Shared', 'Changed']);

    // Ordering parity when an earlier topic carrying duplicated text is later replaced,
    // when a replacement is backdated, or when equal recorded times have different valid_from:
    await write({ kind: 'constraint', text: 'X', topic: 'a' });
    await write({ kind: 'requirement', text: 'Y', topic: 'b' });
    await write({ kind: 'constraint', text: 'X', topic: 'c' });
    await write({ kind: 'constraint', text: 'Z', topic: 'a' });
    assert.deepEqual(writer.getProject('release').active_constraints, ['Y', 'X', 'Z']);
    await writer.ingestProjectEvent('release', { kind: 'decision', text: 'Later written', topic: 'backdate', at: at + 100 });
    await writer.ingestProjectEvent('release', { kind: 'decision', text: 'Backdated replacement', topic: 'backdate', at: at + 50 });
    assert.ok(writer.getProject('release').current_decisions.includes('Backdated replacement'));
    assert.ok(!writer.getProject('release').current_decisions.includes('Later written'));
    const same_at = at + 200;
    await writer.ingestProjectEvent('release', { kind: 'goal', text: 'Later valid', topic: 'g1', at: same_at, valid_from: same_at + 10 });
    await writer.ingestProjectEvent('release', { kind: 'goal', text: 'Earlier valid', topic: 'g2', at: same_at, valid_from: same_at - 10 });
    assert.deepEqual(writer.getProject('release').active_goals, ['Earlier valid', 'Later valid']);
    // BigInt metadata in the in-memory store must remain supported on initial write and exact retry.
    const big_event = { kind: 'risk' as const, text: 'Overflow check', topic: 'bigint-risk', metadata: { seq: 42n }, at: same_at + 1 };
    const big_id = await writer.ingestProjectEvent('release', big_event);
    assert.equal(await writer.ingestProjectEvent('release', big_event), big_id);

    const { created_at: _created, updated_at: _updated, ...kept } = writer.getProject('release');
    const { created_at: _rebuilt_created, updated_at: _rebuilt_updated, ...rebuilt } = await new project_memory({ memory, ...config }).openProject(config);
    assert.deepEqual(kept, rebuilt, 'the kept summary must equal the one a replay builds');
    await memory.close();
});

// Holds the next import into memory until a later import has finished, as a slow embedding would,
// so the write that started first finishes last. A later write that waits for the held one, as a
// serialized write does, cannot finish first, so the hold also ends after 200 ms. Returns the log
// of import starts and ends, each named by the kind of project event it writes.
const hold_next_import = (memory: long_memory): string[] => {
    const imports: string[] = [];
    const original = memory.applyImportPlan.bind(memory);
    let release = () => { };
    const released = new Promise<void>((resolve) => { release = resolve; });
    let held = false;
    memory.applyImportPlan = async (plan) => {
        const kind = String(plan.nodes_to_create[0]?.metadata.project_event_kind ?? plan.sync_item_id);
        imports.push(`start ${kind}`);
        if (!held) {
            held = true;
            const timer = setTimeout(release, 200);
            await released;
            clearTimeout(timer);
        }
        const result = await original(plan);
        imports.push(`end ${kind}`);
        release();
        return result;
    };
    return imports;
};

const replayed_summary = async (memory: long_memory) => {
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const { created_at: _created, updated_at: _updated, ...summary } = await new project_memory({ memory, ...config }).openProject(config);
    return summary;
};

const kept_summary = (manager: project_memory) => {
    const { created_at: _created, updated_at: _updated, ...summary } = manager.getProject('release');
    return summary;
};

test('overlapping writes to one project run one at a time, in the order a replay of the store uses', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);
    await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Seed decision.', topic: 'seed' });
    await manager.ingestProjectEvent('release', { kind: 'task', text: 'Ship v2', topic: 'Ship v2', status: 'open' });

    const decisions = hold_next_import(memory);
    await Promise.all([
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Slow decision A.', topic: 'a' }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Fast decision B.', topic: 'b' }),
    ]);
    assert.deepEqual(decisions, ['start decision', 'end decision', 'start decision', 'end decision'], 'the second write must start its import only after the first one finished');
    assert.deepEqual(kept_summary(manager).current_decisions, ['Seed decision.', 'Slow decision A.', 'Fast decision B.']);
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));

    hold_next_import(memory);
    await Promise.all([
        manager.ingestProjectEvent('release', { kind: 'task', text: 'Ship v2', topic: 'Ship v2', status: 'completed' }),
        manager.ingestProjectEvent('release', { kind: 'task', text: 'Ship v2', topic: 'Ship v2', status: 'open' }),
    ]);
    assert.deepEqual(kept_summary(manager).open_tasks, ['Ship v2'], 'the task reopened after it was completed');
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));
    await memory.close();
});

test('a write that calls another write of the same manager runs it inline, and a concurrent write waits for the whole outer write', { timeout: 30_000 }, async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);

    // createSkill writes the skill event, then registers its asset, which writes an asset event.
    const imports = hold_next_import(memory);
    const [skill] = await Promise.all([
        manager.createSkill('release', { name: 'Release checklist', description: 'Steps before a release.', instructions: ['Tag the build.'], triggers: ['release'] }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Ship on Fridays.', topic: 'release day' }),
    ]);
    assert.equal(skill.version, 1);
    assert.deepEqual(imports, ['start skill', 'end skill', 'start asset', 'end asset', 'start decision', 'end decision'],
        'the decision must wait until the skill and the asset it registers are both written');
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));
    await memory.close();
});

test('a write that fails does not stop the writes queued after it', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);
    const original = memory.applyImportPlan.bind(memory);
    let failures = 1;
    memory.applyImportPlan = (plan) => failures-- > 0 ? Promise.reject(new Error('store unavailable')) : original(plan);

    const [failed, written] = await Promise.allSettled([
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Lost decision.', topic: 'lost' }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Kept decision.', topic: 'kept' }),
    ]);
    assert.equal(failed.status, 'rejected');
    assert.equal(written.status, 'fulfilled');
    assert.deepEqual(kept_summary(manager).current_decisions, ['Kept decision.']);
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));
    await memory.close();
});

const vector_of = (text: string): number[] => Array.from({ length: 8 }, (_, index) => ((text.charCodeAt(index % text.length) % 13) + 1) / 13);

// Calls that each wait until a second call is in flight, then return the later call first. A call
// that stays alone, as one does when writes embed one at a time, returns after 500 ms instead.
const paired_calls = () => {
    let in_flight = 0;
    let most_in_flight = 0;
    const waiting: Array<() => void> = [];
    const pair = async () => {
        in_flight += 1;
        most_in_flight = Math.max(most_in_flight, in_flight);
        await new Promise<void>((resolve) => {
            waiting.push(resolve);
            if (waiting.length === 2) {
                waiting[1]();
                setImmediate(waiting[0]);
            } else setTimeout(resolve, 500);
        });
        in_flight -= 1;
    };
    return { pair, most_in_flight: () => most_in_flight };
};

test('overlapping ingests to one project embed at the same time and still apply in call order', async () => {
    const calls = paired_calls();
    let pairing = false;
    const memory = createMemory({
        store: 'memory',
        embedding_provider: async (text: string) => {
            if (pairing) await calls.pair();
            return vector_of(text);
        },
    });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);
    await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Seed decision.', topic: 'seed' });

    pairing = true;
    const [first, second] = await Promise.all([
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'First decision.', topic: 'first' }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Second decision.', topic: 'second' }),
    ]);
    pairing = false;
    assert.equal(calls.most_in_flight(), 2, 'the second write must embed while the first one is still embedding');
    assert.deepEqual(kept_summary(manager).current_decisions, ['Seed decision.', 'First decision.', 'Second decision.'],
        'the writes must apply in the order they were called, although the second embedding finished first');
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));
    assert.deepEqual((await memory.explain(first)).node?.vectors.semantic, vector_of('First decision.'), 'the stored vector is the one the provider returned');
    assert.deepEqual((await memory.explain(second)).node?.vectors.semantic, vector_of('Second decision.'));
    await memory.close();
});

test('a failed embedding fails only its own write and leaves the project state and the write queue as they were', async () => {
    const memory = createMemory({
        store: 'memory',
        embedding_provider: async (text: string) => {
            if (text === 'Unembeddable decision.') throw new Error('embedding provider unavailable');
            return vector_of(text);
        },
    });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);

    // The failing write's embedding fails while an earlier write still holds the queue.
    hold_next_import(memory);
    const [held, failed, after] = await Promise.allSettled([
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Held decision.', topic: 'held' }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Unembeddable decision.', topic: 'unembeddable' }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Later decision.', topic: 'later' }),
    ]);
    assert.equal(held.status, 'fulfilled');
    assert.equal(after.status, 'fulfilled', 'a write queued after a failed embedding must still run');
    assert.ok(failed.status === 'rejected' && failed.reason instanceof Error);
    assert.equal(failed.reason.message, 'embedding provider unavailable', 'the write must fail with the provider\'s error');
    assert.deepEqual(kept_summary(manager).current_decisions, ['Held decision.', 'Later decision.']);
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));
    await memory.close();
});

test('overlapping first links of one connector both succeed and link it once', async () => {
    const connects = paired_calls();
    const registry = new ConnectorRegistry().register('slow_docs', (connector_config) => {
        const connector = default_connector_registry.load('docs', connector_config);
        const connect = connector.connect.bind(connector);
        connector.connect = async (options) => {
            await connects.pair();
            return connect(options);
        };
        return connector;
    });
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config, connector_registry: registry });
    await manager.createProject(config);

    const results = await Promise.allSettled([
        manager.linkSourceIfAbsent('release', { connector_id: 'slow_docs' }),
        manager.linkSourceIfAbsent('release', { connector_id: 'slow_docs' }),
    ]);
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'fulfilled']);
    assert.equal(connects.most_in_flight(), 2, 'both links must connect at the same time, outside the write queue');
    assert.deepEqual(manager.getProject('release').linked_sources.map((source) => source.connector_id), ['slow_docs']);
    await manager.linkSourceIfAbsent('release', { connector_id: 'slow_docs' });
    assert.equal(manager.getProject('release').linked_sources.length, 1, 'a later link of a linked connector changes nothing');
    await assert.rejects(manager.linkSourceToProject('release', { connector_id: 'slow_docs' }), /connector already linked to project release: slow_docs/);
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
    const manager = new project_memory({ memory, ...config, connector_registry: default_connector_registry });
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

// A source fetch the test holds until it calls release(), or for 1 s at most. A write that waits
// for the held sync, as one queued behind it would, cannot let the test release it first, so the
// hold then ends by itself and ended_by() says so.
const fetch_hold = () => {
    let release = () => { };
    const released = new Promise<'release'>((resolve) => { release = () => resolve('release'); });
    let started = () => { };
    const holding = new Promise<void>((resolve) => { started = resolve; });
    let ended_by: 'release' | 'timeout' | null = null;
    const hold = async () => {
        started();
        let timer: ReturnType<typeof setTimeout> | undefined;
        ended_by = await Promise.race([released, new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), 1_000); })]);
        clearTimeout(timer);
    };
    return { hold, holding, release, ended_by: () => ended_by };
};

// The docs connector over release_documents. Its next sync waits in next_fetch's hold before it
// fetches, and fails instead when next_fetch_fails is set.
let next_fetch: ReturnType<typeof fetch_hold> | null = null;
let next_fetch_fails = false;
const gated_registry = new ConnectorRegistry().register('gated_docs', () => {
    const connector = default_connector_registry.load('docs');
    const connect = connector.connect.bind(connector);
    connector.connect = () => connect({ documents: release_documents });
    const sync = connector.sync.bind(connector);
    connector.sync = async function* (params) {
        const hold = next_fetch;
        next_fetch = null;
        if (hold) await hold.hold();
        if (next_fetch_fails) {
            next_fetch_fails = false;
            throw new Error('source unavailable');
        }
        yield* sync(params);
    };
    return connector;
});

const gated_project = async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config, connector_registry: gated_registry });
    await manager.createProject(config);
    await manager.linkSourceToProject('release', { connector_id: 'gated_docs' });
    return { memory, manager };
};

test('a write to a project during a connector sync\'s fetch completes without waiting for the sync', async () => {
    const { memory, manager } = await gated_project();
    await manager.ingestProjectEvent('release', { kind: 'task', text: 'Ship v2', topic: 'Ship v2', status: 'open' });
    const fetch = fetch_hold();
    next_fetch = fetch;
    const syncing = manager.syncProjectSource('release', 'gated_docs');
    await fetch.holding;
    await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Decided during the sync.', topic: 'during' });
    await manager.ingestProjectEvent('release', { kind: 'task', text: 'Ship v2', topic: 'Ship v2', status: 'completed' });
    fetch.release();
    const report = await syncing;
    assert.equal(fetch.ended_by(), 'release', 'the writes must finish while the sync is still fetching, not wait for the sync');
    assert.equal(report.created, 3);
    assert.equal((await manager.getAsset('release', 'asset:llm_wiki:gated_docs'))?.payload.node_count, report.node_ids.length, 'the sync must still register its asset');
    assert.deepEqual(kept_summary(manager).current_decisions, ['Decided during the sync.']);
    assert.deepEqual(kept_summary(manager).open_tasks, []);
    // Links live only in the manager, so a replay lists none until a sync links the connector again.
    const { linked_sources: _kept_links, ...kept } = kept_summary(manager);
    const { linked_sources: _replayed_links, ...replayed } = await replayed_summary(memory);
    assert.deepEqual(kept, replayed);
    await memory.close();
});

test('overlapping syncs of one connector run one at a time, each from the cursor the one before it left', async () => {
    const { memory, manager } = await gated_project();
    const fetch = fetch_hold();
    next_fetch = fetch;
    const first = manager.syncProjectSource('release', 'gated_docs');
    await fetch.holding;
    const second = manager.syncProjectSource('release', 'gated_docs');
    fetch.release();
    const [one, two] = await Promise.all([first, second]);
    assert.deepEqual([one.created, one.unchanged], [3, 0], 'the first sync imports the three documents');
    assert.deepEqual([two.created, two.unchanged], [0, 3], 'the second sync must start from the cursor the first one advanced');
    assert.ok(two.started_at >= one.completed_at, 'the second sync must start after the first one finished');
    assert.equal((await manager.getAsset('release', 'asset:llm_wiki:gated_docs'))?.version, 1, 'only the first sync wrote nodes, so only it registers the asset');
    await memory.close();
});

test('a connector sync that fails does not stop the next sync of that connector', async () => {
    const { memory, manager } = await gated_project();
    next_fetch_fails = true;
    const [failed, synced] = await Promise.allSettled([
        manager.syncProjectSource('release', 'gated_docs'),
        manager.syncProjectSource('release', 'gated_docs'),
    ]);
    assert.ok(failed.status === 'rejected' && failed.reason instanceof Error);
    assert.equal(failed.reason.message, 'source unavailable');
    assert.ok(synced.status === 'fulfilled', 'the next sync must run after a failed one');
    assert.equal(synced.value.created, 3);
    await memory.close();
});

test('a failed or dry-run sync keeps the source ref, and a sync never overwrites a newer setProjectSourceRef', async () => {
    const { memory, manager } = await gated_project();
    const source = () => manager.getProject('release').linked_sources.find((item) => item.connector_id === 'gated_docs')!;
    next_fetch_fails = true;
    await assert.rejects(manager.syncProjectSource('release', 'gated_docs', { current_ref: 'failed-ref' }));
    // A subsequent sync without current_ref proves the failed ref was not leaked onto the internal link either.
    await manager.syncProjectSource('release', 'gated_docs');
    assert.equal(source().current_ref, null, 'a failed sync must not advance the source ref');

    await manager.syncProjectSource('release', 'gated_docs', { current_ref: 'dry-ref', dry_run: true });
    assert.equal(source().current_ref, null, 'a dry-run sync must not commit the source ref');

    await manager.syncProjectSource('release', 'gated_docs', { current_ref: 'ref-1' });
    assert.equal(source().current_ref, 'ref-1');

    // While a sync with ref-stale is in flight, a newer setProjectSourceRef must win.
    const fetch = fetch_hold();
    next_fetch = fetch;
    const in_flight = manager.syncProjectSource('release', 'gated_docs', { current_ref: 'ref-stale' });
    await fetch.holding;
    manager.setProjectSourceRef('release', 'gated_docs', 'ref-newer');
    fetch.release();
    await in_flight;
    assert.equal(source().current_ref, 'ref-newer', 'an in-flight sync must not overwrite a newer setProjectSourceRef');

    const future = Date.now() + 60_000;
    manager.getProject('release').updated_at = future;
    manager.setProjectSourceRef('release', 'gated_docs', 'ref-2');
    assert.equal(source().current_ref, 'ref-2');
    assert.equal(manager.getProject('release').updated_at, future, 'a ref update must not move updated_at back');
    await memory.close();
});

// A local source of two TypeScript files, one calling the other, through a connector whose next
// sync fails right after the store applied its first item, as a source that drops part way would.
const flaky_source = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-project-flaky-source-'));
    writeFileSync(join(directory, 'alpha.ts'), 'export function alphaRelease(): number {\n    return betaRelease() + 1;\n}\n');
    writeFileSync(join(directory, 'beta.ts'), 'export function betaRelease(): number {\n    return 2;\n}\n');
    let fail_next = false;
    const registry = new ConnectorRegistry().register('flaky_local', () => {
        const connector = default_connector_registry.load('local', { root: directory });
        const sync = connector.sync.bind(connector);
        connector.sync = async function* (params) {
            const failing = fail_next;
            fail_next = false;
            for await (const item of sync(params)) {
                yield item;
                if (failing) throw new Error('source page 2 unavailable');
            }
        };
        return connector;
    });
    return { registry, fail_next_sync: () => { fail_next = true; }, remove: () => rmSync(directory, { recursive: true, force: true }) };
};

// The code graph and conflicts a project manager reads.
const code_reads = async (manager: project_memory) => ({
    alpha: await manager.searchCodeSymbols('release', 'alphaRelease'),
    beta: await manager.searchCodeSymbols('release', 'betaRelease'),
    beta_callers: await manager.getCodeCallers('release', 'betaRelease'),
    conflicts: (await manager.recallProject('release', { text: '', token_budget: 256 }, 'project_historical')).contradictions,
});

test('a connector sync that fails part way records what it imported, so the kept code graph equals a replay\'s after the next sync', async () => {
    const source = flaky_source();
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    try {
        const manager = new project_memory({ memory, ...config, connector_registry: source.registry });
        await manager.createProject(config);
        await manager.linkSourceToProject('release', { connector_id: 'flaky_local' });
        source.fail_next_sync();
        await assert.rejects(manager.syncProjectSource('release', 'flaky_local'), { message: 'source page 2 unavailable' }, 'the sync must fail with the source\'s error');
        const next = await manager.syncProjectSource('release', 'flaky_local');
        assert.ok(next.unchanged > 0, 'the cursor the failed sync advanced must make the next sync skip the item it imported');

        const replay = new project_memory({ memory, ...config, connector_registry: source.registry });
        await replay.openProject(config);
        const replayed = await code_reads(replay);
        assert.ok(replayed.alpha.length > 0 && replayed.beta.length > 0, 'a replay must find both files\' symbols');
        assert.deepEqual(await code_reads(manager), replayed, 'the kept code graph and conflicts must equal a replay\'s');
    } finally {
        await memory.close();
        source.remove();
    }
});

test('a sync recorded after writes queued ahead of it never moves the project updated_at back', async () => {
    let fetched = () => { };
    const fetch_done = new Promise<void>((resolve) => { fetched = resolve; });
    const registry = new ConnectorRegistry().register('docs_once', () => {
        const connector = default_connector_registry.load('docs');
        const connect = connector.connect.bind(connector);
        connector.connect = () => connect({ documents: release_documents });
        const sync = connector.sync.bind(connector);
        connector.sync = async function* (params) {
            yield* sync(params);
            fetched();
        };
        return connector;
    });
    // The slow decision embeds until the sync has fetched, and 5 ms longer, so the decision queued
    // behind it takes its time after the sync finished and before the sync is recorded.
    const memory = createMemory({
        store: 'memory',
        embedding_provider: async (text: string) => {
            if (text === 'Slow decision.') {
                await fetch_done;
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            return vector_of(text);
        },
    });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config, connector_registry: registry });
    await manager.createProject(config);
    await manager.linkSourceToProject('release', { connector_id: 'docs_once' });

    const [, later, report] = await Promise.all([
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Slow decision.', topic: 'slow' }),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Later decision.', topic: 'later' }),
        manager.syncProjectSource('release', 'docs_once', { dry_run: true }),
    ]);
    const later_at = (await memory.explain(later)).node?.temporal.recorded_at ?? Number.NaN;
    assert.ok(report.completed_at < later_at, 'the test needs the sync to finish before the later decision takes its time');
    const updated_at = manager.getProject('release').updated_at;
    assert.ok(updated_at >= later_at, `recording the sync moved updated_at back from ${later_at} to ${updated_at}`);
    await memory.close();
});

// An embedding provider whose calls for the gated texts each wait until all of them are embedding
// at once, or for 1 s when one of them does not start meanwhile, as when a write embeds only in its
// turn behind another. Other texts embed at once. most_in_flight() is the largest number of gated
// texts that were embedding at the same time.
const gated_embedder = (gated: readonly string[]) => {
    const in_flight = new Set<string>();
    let most_in_flight = 0;
    let open = () => { };
    const all_started = new Promise<void>((resolve) => { open = resolve; });
    const provider = async (text: string) => {
        if (gated.includes(text)) {
            in_flight.add(text);
            most_in_flight = Math.max(most_in_flight, in_flight.size);
            if (in_flight.size === gated.length) open();
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([all_started, new Promise<void>((resolve) => { timer = setTimeout(resolve, 1_000); })]);
            clearTimeout(timer);
            in_flight.delete(text);
        }
        return vector_of(text);
    };
    return { provider, most_in_flight: () => most_in_flight };
};

const release_skill = { name: 'Release checklist', description: 'Steps before a release.', instructions: ['Tag the build.'], triggers: ['release'] };
const release_wiki = { type: 'llm_wiki' as const, name: 'Release wiki', description: 'Pages about releases.', owner_id: 'project', source_type: 'docs', content_ref: 'longmemory://release/wiki' };

test('a save overlapping a skill write and an asset write does not wait for their embeddings', async () => {
    // The texts the skill event, the skill's asset event, the asset event and the decision embed.
    const embedder = gated_embedder([
        'Release checklist\n\nSteps before a release.\n\n1. Tag the build.',
        'skill: Release checklist\n\nSteps before a release.',
        'llm_wiki: Release wiki\n\nPages about releases.',
        'Ship on Fridays.',
    ]);
    const memory = createMemory({ store: 'memory', embedding_provider: embedder.provider });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);

    const imports = hold_next_import(memory);
    const [skill, wiki, decision] = await Promise.all([
        manager.createSkill('release', release_skill),
        manager.registerAsset('release', release_wiki),
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Ship on Fridays.', topic: 'release day' }),
    ]);
    assert.equal(embedder.most_in_flight(), 4, 'the skill, its asset, the asset and the decision must all embed before any of them waits for its turn');
    assert.deepEqual(imports, ['start skill', 'end skill', 'start asset', 'end asset', 'start asset', 'end asset', 'start decision', 'end decision'],
        'the writes must still apply one at a time, in call order');
    const skill_asset = await manager.getAsset('release', `asset:skill:${skill.skill_id}`);
    assert.deepEqual((await memory.explain(skill.node_id)).node?.vectors.semantic, vector_of('Release checklist\n\nSteps before a release.\n\n1. Tag the build.'));
    assert.deepEqual((await memory.explain(skill_asset?.node_id ?? '')).node?.vectors.semantic, vector_of('skill: Release checklist\n\nSteps before a release.'));
    assert.deepEqual((await memory.explain(wiki.node_id)).node?.vectors.semantic, vector_of('llm_wiki: Release wiki\n\nPages about releases.'));
    assert.deepEqual((await memory.explain(decision)).node?.vectors.semantic, vector_of('Ship on Fridays.'));
    assert.deepEqual(kept_summary(manager), await replayed_summary(memory));
    await memory.close();
});

test('a connector sync embeds the asset it registers before it waits for its turn', async () => {
    const asset_text = 'llm_wiki: docs\n\nStructured document pages and linkable project knowledge from docs';
    const embedder = gated_embedder(['Earlier decision.', asset_text]);
    const memory = createMemory({ store: 'memory', embedding_provider: embedder.provider });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config, connector_registry: default_connector_registry });
    await manager.createProject(config);
    await manager.linkSourceToProject('release', { connector_id: 'docs', config: { documents: release_documents } });

    // The decision holds the queue while it embeds, so the sync's turn comes after it.
    const [, report] = await Promise.all([
        manager.ingestProjectEvent('release', { kind: 'decision', text: 'Earlier decision.', topic: 'earlier' }),
        manager.syncProjectSource('release', 'docs'),
    ]);
    assert.ok(report.node_ids.length > 0, 'the sync must import nodes, so it registers its asset');
    assert.equal(embedder.most_in_flight(), 2, 'the sync\'s asset must embed while the decision queued ahead of it is still embedding');
    const asset = await manager.getAsset('release', 'asset:llm_wiki:docs');
    assert.deepEqual((await memory.explain(asset?.node_id ?? '')).node?.vectors.semantic, vector_of(asset_text));
    // Links live only in the manager, so a replay lists none until a sync links the connector again.
    const { linked_sources: _kept_links, ...kept } = kept_summary(manager);
    const { linked_sources: _replayed_links, ...replayed } = await replayed_summary(memory);
    assert.deepEqual(kept, replayed);
    await memory.close();
});

// Every read of a project that depends on its kept state or on the skills and assets in the store.
// The context's recall scores decay with the time of the read, so they are left out.
const derived_reads = async (manager: project_memory) => ({
    summary: kept_summary(manager),
    decisions: await manager.getProjectDecisions('release'),
    tasks: await manager.getProjectTasks('release'),
    skills: await manager.listSkills('release', true),
    matches: await manager.matchSkills('release', 'release checklist', 'builder'),
    assets: await manager.listAssets('release', true),
    loadout: await manager.resolveAssetLoadout('release', { query: 'release checklist', agent_id: 'builder', include_unbound: true, now: 1_790_000_000_000 }),
    context: JSON.parse(JSON.stringify(await manager.getProjectContext('release', 'release checklist', 2048, 'builder'), (key, value: unknown) => key === 'score' ? undefined : value)) as unknown,
});

test('after skill and asset writes, failed embeddings included, every read of the kept state equals a rebuild from the store', async () => {
    let failing: string | null = null;
    const memory = createMemory({
        store: 'memory',
        embedding_provider: async (text: string) => {
            if (text === failing) throw new Error('embedding provider unavailable');
            return vector_of(text);
        },
    });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);
    await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Ship on Fridays.', topic: 'release day' });
    await manager.ingestProjectEvent('release', { kind: 'task', text: 'Write the release notes', topic: 'notes', status: 'open' });

    const skill = await manager.createSkill('release', { ...release_skill, agent_ids: ['builder'] });
    await manager.createSkill('release', { ...release_skill, instructions: ['Tag the build.', 'Publish the notes.'] });
    await manager.bindSkill('release', skill.skill_id, ['builder', 'reviewer']);
    const hotfix = await manager.createSkill('release', { name: 'Hotfix', description: 'Patch a release.', instructions: ['Branch from the tag.'], triggers: ['hotfix'] });
    await manager.archiveSkill('release', hotfix.skill_id);
    const wiki = await manager.registerAsset('release', release_wiki);
    await manager.governAsset('release', wiki.asset_id, { status: 'approved', description: 'Approved pages about releases.' });

    // A skill whose asset fails to embed and an asset that fails to embed store nothing.
    failing = 'skill: Rollback\n\nUndo a release.';
    await assert.rejects(
        manager.createSkill('release', { skill_id: 'skill:rollback', name: 'Rollback', description: 'Undo a release.', instructions: ['Revert the tag.'], triggers: ['rollback'] }),
        /embedding provider unavailable/,
    );
    failing = 'llm_wiki: Broken wiki\n\nPages that fail to embed.';
    await assert.rejects(manager.registerAsset('release', { ...release_wiki, asset_id: 'asset:broken', name: 'Broken wiki', description: 'Pages that fail to embed.' }), /embedding provider unavailable/);
    failing = null;
    assert.equal(await manager.getSkill('release', 'skill:rollback'), null, 'a skill write whose embedding failed must store no skill');
    assert.equal(await manager.getAsset('release', 'asset:broken'), null, 'an asset write whose embedding failed must store no asset');
    await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Freeze on Thursdays.', topic: 'freeze' });

    const kept = await derived_reads(manager);
    assert.equal(kept.skills.length, 2);
    assert.equal(kept.assets.length, 3);
    const rebuilt = new project_memory({ memory, ...config });
    await rebuilt.openProject(config);
    assert.deepEqual(kept, await derived_reads(rebuilt), 'every read of the kept state must equal the same read of a rebuild from the store');
    await memory.close();
});

// Input that breaks the types, as from an untyped caller, must still reach the write's own
// validation: a promise that rejects with its error, never an exception thrown at the call.
test('malformed skill and asset input rejects with the write\'s validation error instead of throwing at the call', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);

    let skill: Promise<unknown> | undefined;
    assert.doesNotThrow(() => { skill = manager.createSkill('release', { name: '', description: 'd', triggers: ['t'] } as unknown as project_skill_input); });
    await assert.rejects(skill as Promise<unknown>, /^Error: skill name is required$/);
    let asset: Promise<unknown> | undefined;
    assert.doesNotThrow(() => {
        asset = manager.registerAsset('release', { type: 'bogus', description: 'd', owner_id: 'o', source_type: 's', content_ref: 'c' } as unknown as memory_asset_input);
    });
    await assert.rejects(asset as Promise<unknown>, /^Error: asset type must be one of chat_memory, skill, llm_wiki, code_graph$/);
    await memory.close();
});

test('session turns about the same subject remain separate without contradictions', async () => {
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'p', name: 'P' });
    await manager.createProject({ tenant_id: 'default', project_id: 'p', name: 'P' });
    const first = await manager.ingestProjectEvent('p', { kind: 'session_turn', topic: 'database', text: 'The database is PostgreSQL.', at: 1000 });
    const second = await manager.ingestProjectEvent('p', { kind: 'session_turn', topic: 'database', text: 'The database is MySQL.', at: 2000 });
    assert.equal((await memory.explain(first)).node?.state.status, 'active');
    assert.equal((await memory.explain(second)).incoming_edges.filter((edge) => edge.type === 'contradicts').length, 0);
    assert.equal((await memory.explain(second)).outgoing_edges.filter((edge) => edge.type === 'contradicts').length, 0);
    await memory.close();
});

test('project context bounds conflict text and excludes superseded endpoints', async () => {
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'p', name: 'P' });
    await manager.createProject({ tenant_id: 'default', project_id: 'p', name: 'P' });
    await manager.ingestProjectEvent('p', { kind: 'manual_fact', topic: 'database', text: `The database is PostgreSQL. ${'detail '.repeat(1000)}`, at: 1000 });
    await manager.ingestProjectEvent('p', { kind: 'manual_fact', topic: 'database', text: `The database is MySQL. ${'detail '.repeat(1000)}`, at: 2000 });
    const before = await manager.getProjectContext('p', 'database', 256);
    assert.ok(before.contradictions.length > 0);
    assert.ok(JSON.stringify(before.contradictions).length < 1024);
    await manager.ingestProjectEvent('p', { kind: 'manual_fact', topic: 'database', text: 'The database is SQLite.', at: 3000, replace_current: true });
    const after = await manager.getProjectContext('p', 'database', 256);
    assert.equal(after.contradictions.length, 0);
    await memory.close();
});

test('project context bounds fixed summary and constraint fields', async () => {
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'p', name: 'P' });
    const description = 'Project description '.repeat(300);
    const constraint = 'Keep the audit trail. '.repeat(300);
    await manager.createProject({ tenant_id: 'default', project_id: 'p', name: 'P', description });
    await manager.ingestProjectEvent('p', { kind: 'constraint', text: constraint });
    for (const budget of [64, 256]) {
        const packet = await manager.getProjectContext('p', 'planning', budget);
        const fixed = {
            project_summary: packet.project_summary,
            current_goal: packet.current_goal,
            hard_constraints: packet.hard_constraints,
            relevant_architecture: packet.relevant_architecture,
            active_decisions: packet.active_decisions,
            open_tasks: packet.open_tasks,
            known_failures: packet.known_failures,
            contradictions: packet.contradictions,
            suggested_next_steps: packet.suggested_next_steps,
        };
        assert.ok(count_tokens(JSON.stringify(fixed)) <= budget);
        assert.equal(packet.debug_trace.within_budget, true);
        if (budget === 256) {
            assert.ok(packet.project_summary.length > 0);
            assert.ok(packet.hard_constraints.length > 0);
        }
    }
    const roomy = await manager.getProjectContext('p', 'planning', 4096);
    assert.equal(roomy.project_summary, description);
    assert.deepEqual(roomy.hard_constraints, [constraint]);
    await memory.close();
});

test('conflict dismissal and memory archival survive reopening and remain project scoped', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-conflict-'));
    const db_path = join(directory, 'memory.db');
    const memory = createMemory({ store: 'sqlite', db_path });
    const config = { tenant_id: 'default', project_id: 'p', name: 'P' };
    const manager = new project_memory({ ...config, memory });
    await manager.createProject(config);
    const first = await manager.ingestProjectEvent('p', { kind: 'manual_fact', topic: 'db', text: 'The database is PostgreSQL.', at: 1000 });
    await manager.ingestProjectEvent('p', { kind: 'manual_fact', topic: 'db', text: 'The database is MySQL.', at: 2000 });
    const conflicts = (await manager.recallProject('p', { text: '', token_budget: 2048 }, 'project_historical')).contradictions;
    assert.equal(conflicts.length, 1);
    await manager.dismissConflict('p', conflicts[0].edge_id);
    assert.equal((await manager.recallProject('p', { text: '' }, 'project_historical')).contradictions.length, 0);
    await memory.close();
    const reopened = createMemory({ store: 'sqlite', db_path });
    const reader = new project_memory({ ...config, memory: reopened });
    await reader.openProject(config);
    assert.equal((await reader.recallProject('p', { text: '' }, 'project_historical')).contradictions.length, 0);
    await reader.archiveMemory('p', first);
    await assert.rejects(reader.archiveMemory('p', 'not-in-project'), /not found/);
    assert.equal((await reopened.explain(first)).node?.state.status, 'superseded');
    await reopened.close();
    const again = createMemory({ store: 'sqlite', db_path });
    assert.equal((await again.explain(first)).node?.state.status, 'superseded');
    await again.close();
    rmSync(directory, { recursive: true, force: true });
});

test('conflict reports paginate compact entries while preserving the total count', async () => {
    const memory = createMemory({ store: 'memory' });
    const manager = new project_memory({ memory, tenant_id: 'default', project_id: 'p', name: 'P' });
    await manager.createProject({ tenant_id: 'default', project_id: 'p', name: 'P' });
    for (const [index, text] of ['The database is PostgreSQL.', 'The database is MySQL.', 'The cache is Redis.', 'The cache is Memcached.'].entries()) {
        await manager.ingestProjectEvent('p', { kind: 'manual_fact', text, at: 1000 + index * 1000 });
    }
    const first = await manager.reportConflicts('p', 0, 1);
    const second = await manager.reportConflicts('p', 1, 1);
    assert.equal(first.count, 2);
    assert.equal(second.count, 2);
    assert.equal(first.conflicts.length, 1);
    assert.equal(second.conflicts.length, 1);
    assert.notEqual(first.conflicts[0].edge_id, second.conflicts[0].edge_id);
    assert.equal(first.conflicts[0].text_a, null);
    await memory.close();
});

test('project context reports estimated tokens removed by its budget', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'efficiency', name: 'Efficiency' };
    const manager = new project_memory({ memory, ...config });
    try {
        await manager.createProject(config);
        await manager.ingestProjectEvent('efficiency', { kind: 'goal', text: `Release safely ${'important details '.repeat(300)}` });
        await manager.getProjectContext('efficiency', 'release', 128);
        const stats = await memory.getStats();
        assert.equal(stats.efficiency.context.packets, 1);
        assert.ok(stats.efficiency.context.estimated_tokens_omitted > 0);
    } finally { await memory.close(); }
});

test('long imported sessions compact old turns while retaining history and preventing reimport', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'compact', name: 'Compact' };
    const manager = new project_memory({ memory, ...config });
    const messages = Array.from({ length: 36 }, (_, i) => ({ role: 'assistant' as const, content: `Decision ${i}: ${'Use safe deployment settings. '.repeat(30)}`, at: 1000 + i }));
    try {
        await manager.createProject(config);
        const session = await manager.importSession('compact', { session_id: 'session-1', agent_id: 'agent', provider: 'test', messages });
        const old = (await memory.explain(session.node_ids[0])).node!;
        const recent = (await memory.explain(session.node_ids.at(-1)!)).node!;
        assert.equal(old.state.status, 'superseded');
        assert.equal(recent.state.status, 'active');
        assert.equal((await memory.getStats()).efficiency.archived_session_turns, 28);
        const strict = await memory.recall({ text: 'deployment settings', mode: 'strict', permission_context: { project_ids: ['compact'] }, token_budget: 16 }) as import('../recall/strict_recall.js').StrictRecallResult;
        assert.ok(!strict.trace.candidates.some((candidate) => candidate.id === session.node_ids[0]));
        const historical = await memory.recall({ text: 'safe deployment', mode: 'historical', permission_context: { project_ids: ['compact'] } }) as import('../recall/historical_recall.js').HistoricalRecallResult;
        assert.ok(historical.timeline.entries.some((entry) => entry.id === session.node_ids[0]));
        const efficiency = (await memory.getStats()).efficiency;
        assert.ok(efficiency.recall.superseded_session_turns_filtered > 0);
        assert.ok(efficiency.recall.estimated_tokens_omitted > 0);
        assert.ok((await memory.explain(session.node_ids[0])).incoming_edges.some((edge) => edge.type === 'supersedes'));
        assert.equal((await manager.listSessions('compact'))[0].message_count, 36);
        await assert.rejects(manager.importSession('compact', { session_id: 'session-1', agent_id: 'agent', provider: 'test', messages }), /already imported/);
    } finally { await memory.close(); }
});

test('session compaction preserves summaries and history after reopening SQLite', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-compact-'));
    const db_path = join(directory, 'memory.db');
    const config = { tenant_id: 'default', project_id: 'compact', name: 'Compact' };
    let memory = createMemory({ store: 'sqlite', db_path });
    try {
        let manager = new project_memory({ memory, ...config });
        await manager.createProject(config);
        const messages = Array.from({ length: 32 }, (_, i) => ({ role: 'assistant' as const, content: `Unique lighthouse decision ${i}: ${'deploy carefully. '.repeat(40)}`, at: 1000 + i }));
        const session = await manager.importSession('compact', { session_id: 'persist', agent_id: 'agent', provider: 'test', messages });
        await memory.close();
        memory = createMemory({ store: 'sqlite', db_path });
        manager = new project_memory({ memory, ...config });
        await manager.openProject(config);
        assert.equal((await manager.listSessions('compact'))[0].message_count, 32);
        assert.equal((await memory.explain(session.node_ids[0])).node?.state.status, 'superseded');
        const strict = await memory.recall({ text: 'lighthouse decision', mode: 'strict', permission_context: { project_ids: ['compact'] } }) as import('../recall/strict_recall.js').StrictRecallResult;
        assert.ok(!strict.trace.candidates.some((candidate) => candidate.id === session.node_ids[0]));
        const historical = await memory.recall({ text: 'lighthouse decision', mode: 'historical', permission_context: { project_ids: ['compact'] } }) as import('../recall/historical_recall.js').HistoricalRecallResult;
        assert.ok(historical.timeline.entries.some((entry) => entry.id === session.node_ids[0]));
        const result = await manager.recallProject('compact', { text: 'lighthouse decision', token_budget: 2048 }, 'project_planning');
        assert.ok(result.memories.some((item) => item.node.metadata.project_event_kind === 'session_summary'));
        await assert.rejects(manager.importSession('compact', { session_id: 'persist', agent_id: 'agent', provider: 'test', messages }), /already imported/);
    } finally { await memory.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('session compaction can be disabled', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'uncompacted', name: 'Uncompacted', session_compaction: false as const };
    const manager = new project_memory({ memory, ...config });
    try {
        await manager.createProject(config);
        const messages = Array.from({ length: 32 }, (_, i) => ({ role: 'assistant' as const, content: `Turn ${i}`, at: 1000 + i }));
        const session = await manager.importSession('uncompacted', { session_id: 'plain', agent_id: 'agent', provider: 'test', messages });
        assert.equal((await memory.explain(session.node_ids[0])).node?.state.status, 'active');
    } finally { await memory.close(); }
});

test('streamed session turns compact when the active threshold is reached again', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'stream', name: 'Stream', session_compaction: { threshold: 4, retain: 1, chunk_size: 2 } };
    const manager = new project_memory({ memory, ...config });
    const ids: string[] = [];
    try {
        await manager.createProject(config);
        for (let i = 0; i < 7; i++) {
            ids.push(await manager.ingestProjectEvent('stream', { kind: 'session_turn', text: `Streamed deployment decision ${i}`, at: 1000 + i, subjective: true, metadata: { session_id: 'stream-1', agent_id: 'agent', provider: 'test', session_role: 'assistant', session_sequence: i } }));
            if (i === 4) assert.equal((await memory.explain(ids[3])).node?.state.status, 'active');
        }
        const states = await Promise.all(ids.map(async (id) => (await memory.explain(id)).node?.state.status));
        assert.deepEqual(states, ['superseded', 'superseded', 'superseded', 'superseded', 'superseded', 'superseded', 'active']);
    } finally { await memory.close(); }
});

test('streamed turns below the threshold do not rescan session history', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'stream-cost', name: 'Stream cost', session_compaction: { threshold: 100, retain: 8 } };
    const manager = new project_memory({ memory, ...config });
    const explain = memory.explain.bind(memory);
    let calls = 0;
    memory.explain = async (id) => { calls++; return explain(id); };
    try {
        await manager.createProject(config);
        calls = 0;
        for (let i = 0; i < 20; i++) await manager.ingestProjectEvent('stream-cost', { kind: 'session_turn', text: `Turn ${i}`, at: 1000 + i, subjective: true, metadata: { session_id: 'cost', session_sequence: i } });
        assert.ok(calls < 80, `expected linear explain calls, received ${calls}`);
    } finally { await memory.close(); }
});

test('a later compaction pass reads active turns without rescanning the archive', async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'stream-batches', name: 'Stream batches', session_compaction: { threshold: 4, retain: 1, chunk_size: 2 } };
    const manager = new project_memory({ memory, ...config });
    const explain = memory.explain.bind(memory);
    let calls = 0;
    memory.explain = async (id) => { calls++; return explain(id); };
    const event = (i: number) => ({ kind: 'session_turn' as const, text: `Batch turn ${i}`, at: 1000 + i, subjective: true, metadata: { session_id: 'batches', session_sequence: i } });
    try {
        await manager.createProject(config);
        for (let i = 0; i < 30; i++) await manager.ingestProjectEvent('stream-batches', event(i));
        calls = 0;
        await manager.ingestProjectEvent('stream-batches', event(30));
        assert.ok(calls < 25, `compaction should read active turns, received ${calls} lookups`);
    } finally { await memory.close(); }
});

test('streamed session threshold counts are restored after reopening', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-stream-reopen-'));
    const db_path = join(directory, 'memory.db');
    const config = { tenant_id: 'default', project_id: 'stream-reopen', name: 'Stream reopen', session_compaction: { threshold: 4, retain: 1 } };
    let memory = createMemory({ store: 'sqlite', db_path });
    let manager = new project_memory({ memory, ...config });
    const ids: string[] = [];
    const event = (i: number) => ({ kind: 'session_turn' as const, text: `Restart turn ${i}`, at: 1000 + i, subjective: true, metadata: { session_id: 'restart', session_sequence: i } });
    try {
        await manager.createProject(config);
        for (let i = 0; i < 3; i++) ids.push(await manager.ingestProjectEvent('stream-reopen', event(i)));
        await memory.close();
        memory = createMemory({ store: 'sqlite', db_path });
        manager = new project_memory({ memory, ...config });
        await manager.openProject(config);
        ids.push(await manager.ingestProjectEvent('stream-reopen', event(3)));
        assert.equal((await memory.explain(ids[0])).node?.state.status, 'superseded');
        assert.equal((await memory.explain(ids[3])).node?.state.status, 'active');
    } finally { await memory.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('interrupted session compaction can be retried without duplicating summaries', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-compact-retry-'));
    const db_path = join(directory, 'memory.db');
    let memory = createMemory({ store: 'sqlite', db_path });
    const config = { tenant_id: 'default', project_id: 'retry-compact', name: 'Retry compact', session_compaction: { threshold: 4, retain: 1, chunk_size: 2 } };
    let manager = new project_memory({ memory, ...config });
    const original = memory.applyImportPlan.bind(memory);
    let fail = true;
    memory.applyImportPlan = async (plan) => {
        if (fail && plan.sync_item_id.startsWith('compact:')) { fail = false; throw new Error('interrupted compaction'); }
        return original(plan);
    };
    try {
        await manager.createProject(config);
        const messages = Array.from({ length: 5 }, (_, i) => ({ role: 'assistant' as const, content: `Decision ${i}`, at: 1000 + i }));
        await assert.rejects(manager.importSession('retry-compact', { session_id: 'retry', agent_id: 'agent', provider: 'test', messages }), /interrupted compaction/);
        await memory.close();
        memory = createMemory({ store: 'sqlite', db_path });
        manager = new project_memory({ memory, ...config });
        await manager.openProject(config);
        await manager.compactSession('retry-compact', 'retry');
        const session = (await manager.listSessions('retry-compact'))[0];
        assert.deepEqual(await Promise.all(session.node_ids.map(async (id) => (await memory.explain(id)).node?.state.status)), ['superseded', 'superseded', 'superseded', 'superseded', 'active']);
        const before = await memory.getStats();
        await manager.compactSession('retry-compact', 'retry');
        assert.equal((await memory.getStats()).nodes, before.nodes);
    } finally { await memory.close(); rmSync(directory, { recursive: true, force: true }); }
});
