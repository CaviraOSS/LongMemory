import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { local_file_connector } from '../../connectors/local/local_file_connector.js';
import { createMemory } from '../create_memory.js';
import { sync_connector } from './connector_ingest.js';

const with_root = async (action: (root: string) => Promise<void>) => {
    const root = mkdtempSync(join(tmpdir(), 'lm-ingest-'));
    try {
        await action(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
};

test('sync batches cursor writes, skips explain for freshly created nodes and caps report plans', async () => {
    await with_root(async (root) => {
        for (const name of ['a', 'b', 'c', 'd', 'e']) writeFileSync(join(root, `${name}.md`), `# ${name}\nBody ${name}.`);
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        const cursor_writes: number[] = [];
        const save = memory.setConnectorCursor!.bind(memory);
        memory.setConnectorCursor = async (key, cursor) => {
            cursor_writes.push(Object.keys(cursor.items).length);
            await save(key, cursor);
        };
        const explain = memory.explain.bind(memory);
        let explains = 0;
        memory.explain = async (...args) => { explains++; return explain(...args); };
        try {
            const report = await sync_connector(connector, memory, { retry_failed: 0, max_report_plans: 2 });
            assert.equal(report.created, 5);
            assert.equal(report.failures.length, 0);
            assert.equal(cursor_writes.length, 1);
            assert.deepEqual(cursor_writes, [5]);
            assert.equal(explains, 0);
            assert.equal(report.plans.length, 2);
            assert.equal(report.plans_omitted, 3);
            assert.ok(report.node_ids.length >= 5);
            assert.equal(Object.keys(report.cursor.items).length, 5);
        } finally {
            await memory.close();
        }
    });
});

test('sync honors cursor_flush_interval for both memory and connector cursor stores', async () => {
    await with_root(async (root) => {
        for (const name of ['a', 'b', 'c', 'd', 'e']) writeFileSync(join(root, `${name}.md`), `# ${name}\nBody ${name}.`);
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        let memory_writes = 0;
        let connector_writes = 0;
        const save = memory.setConnectorCursor!.bind(memory);
        memory.setConnectorCursor = async (key, cursor) => { memory_writes++; await save(key, cursor); };
        const set_cursor = connector.setCursor.bind(connector);
        connector.setCursor = async (cursor) => { connector_writes++; await set_cursor(cursor); };
        try {
            const report = await sync_connector(connector, memory, { retry_failed: 0, cursor_flush_interval: 2 });
            assert.equal(report.created, 5);
            assert.equal(memory_writes, 3);
            assert.equal(connector_writes, 3);
        } finally {
            await memory.close();
        }
    });
});

test('inserting lines in markdown keeps unchanged section node identity', async () => {
    await with_root(async (root) => {
        const path = join(root, 'notes.md');
        writeFileSync(path, '# Alpha\nAlpha body.\n# Beta\nBeta body.\n');
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        try {
            const initial = await sync_connector(connector, memory, { retry_failed: 0 });
            assert.equal(initial.failures.length, 0);
            const nodes = await Promise.all(initial.node_ids.map((id) => memory.explain(id)));
            const alpha = nodes.find((entry) => entry.node?.content.raw.includes('Alpha body.'))!.node!;
            const beta = nodes.find((entry) => entry.node?.content.raw.includes('Beta body.'))!.node!;
            writeFileSync(path, '\n\n# Alpha\nAlpha body.\n# Beta\nBeta body.\n');
            const report = await sync_connector(connector, memory, { retry_failed: 0 });
            assert.deepEqual(report.failures, []);
            assert.ok(report.cursor.items['notes.md'].node_ids.includes(alpha.id));
            assert.ok(report.cursor.items['notes.md'].node_ids.includes(beta.id));
            assert.equal((await memory.explain(alpha.id)).node?.state.status, 'active');
            assert.equal((await memory.explain(beta.id)).node?.state.status, 'active');
        } finally {
            await memory.close();
        }
    });
});

test('sync prefers a cheap loadNode lookup over explain and falls back safely', async () => {
    await with_root(async (root) => {
        writeFileSync(join(root, 'notes.md'), '# Notes\nKeep this section.\n# Other\nOld body.\n');
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        const original_explain = memory.explain.bind(memory);
        let explain_calls = 0;
        let load_calls = 0;
        memory.explain = async (id) => { explain_calls++; return original_explain(id); };
        const with_lookup = Object.assign(memory, {
            loadNode: async (id: string) => { load_calls++; return (await original_explain(id)).node; },
        });
        try {
            const first = await sync_connector(connector, with_lookup, { retry_failed: 0 });
            assert.equal(first.failures.length, 0);
            explain_calls = 0;
            writeFileSync(join(root, 'notes.md'), '# Notes\nKeep this section.\n# Other\nNew body.\n');
            const second = await sync_connector(connector, with_lookup, { retry_failed: 0 });
            assert.deepEqual(second.failures, []);
            assert.ok(load_calls > 0);
            assert.equal(explain_calls, 0);
            const unchanged = second.cursor.items['notes.md'].node_ids;
            assert.ok(unchanged.length >= 2);
        } finally {
            await memory.close();
        }
    });
});

test('sync rethrows abort errors immediately without retrying or applying the plan', async () => {
    await with_root(async (root) => {
        writeFileSync(join(root, 'notes.md'), '# Notes\nBody.');
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        const controller = new AbortController();
        let map_calls = 0;
        let applied = 0;
        connector.mapToHydrograph = async (_item, context) => {
            map_calls++;
            assert.equal(context.signal, controller.signal);
            controller.abort();
            throw new DOMException('aborted', 'AbortError');
        };
        const apply = memory.applyImportPlan.bind(memory);
        memory.applyImportPlan = async (plan) => { applied++; return apply(plan); };
        try {
            await assert.rejects(
                () => sync_connector(connector, memory, { retry_failed: 3, signal: controller.signal }),
                (error: unknown) => error instanceof Error && error.name === 'AbortError',
            );
            assert.equal(map_calls, 1);
            assert.equal(applied, 0);
        } finally {
            await memory.close();
        }
    });
});

test('sync only retries transient operational failures and passes the signal to map and transform', async () => {
    await with_root(async (root) => {
        writeFileSync(join(root, 'notes.md'), '# Notes\nBody.');
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        const original = connector.mapToHydrograph.bind(connector);
        try {
            connector.mapToHydrograph = async () => { throw Object.assign(new Error('invalid item'), { code: 'VALIDATION_FAILED' }); };
            const invalid = await sync_connector(connector, memory, { retry_failed: 3 });
            assert.equal(invalid.failures.length, 1);
            assert.equal(invalid.failures[0].attempts, 1);
            assert.match(invalid.failures[0].message, /invalid item/);
            assert.equal(invalid.applied_plans, 0);
            assert.equal(invalid.node_ids.length, 0);
            assert.equal(Object.keys(invalid.cursor.items).length, 0);

            let calls = 0;
            const controller = new AbortController();
            let transform_signal: AbortSignal | undefined;
            connector.mapToHydrograph = async (item, context) => {
                calls++;
                assert.equal(context.signal, controller.signal);
                if (calls === 1) throw Object.assign(new Error('upstream unavailable'), { status: 503 });
                return original(item, context);
            };
            const report = await sync_connector(connector, memory, {
                retry_failed: 2,
                signal: controller.signal,
                transform_plan: (plan, _item, context) => { transform_signal = context.signal; return plan; },
            });
            assert.equal(calls, 2);
            assert.equal(report.failures.length, 0);
            assert.equal(report.created, 1);
            assert.equal(transform_signal, controller.signal);
        } finally {
            await memory.close();
        }
    });
});

test('aborting after streaming items prevents deletion synthesis', async () => {
    await with_root(async (root) => {
        writeFileSync(join(root, 'keep.md'), '# Keep\nStay.');
        writeFileSync(join(root, 'gone.md'), '# Gone\nRemove.');
        const memory = createMemory({ store: 'memory' });
        const connector = new local_file_connector({ root });
        try {
            const initial = await sync_connector(connector, memory, { retry_failed: 0 });
            assert.equal(initial.created, 2);
            rmSync(join(root, 'gone.md'));
            const controller = new AbortController();
            const events: Array<{ external_id: string; event: string }> = [];
            await assert.rejects(
                async () => {
                    for await (const event of connector.sync({ mode: 'incremental', cursor: initial.cursor, limit: 1, signal: controller.signal })) {
                        events.push({ external_id: event.external_id, event: event.event });
                        if (event.external_id === 'keep.md') controller.abort();
                    }
                },
                (error: unknown) => error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message)),
            );
            assert.ok(events.some((event) => event.external_id === 'keep.md'));
            assert.equal(events.some((event) => event.event === 'deleted'), false);
        } finally {
            await memory.close();
        }
    });
});
