/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/server/mcp_project_reads.test.ts
 *  usage : verifies that project reads from kept project state equal a restarted server's
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create_connector_registry } from '../connectors/registry.js';
import { control_db } from '../control/control_db.js';
import { public_permission } from '../core/connectors/permission.js';
import type { SourceDocument } from '../core/connectors/source_document.js';
import type { long_memory } from '../core/create_memory.js';
import { create_long_memory_app, type long_memory_app } from './app.js';
import type { server_config } from './config.js';

const api_key = 'test-key';

type fetch_hold_control = {
    hold: () => Promise<void>;
    holding: Promise<void>;
    release: () => void;
    ended_by: () => 'release' | 'timeout' | null;
};

// Connector hooks and counters belong to one test fixture; nothing here is shared across tests.
type connector_test_state = {
    connects_in_flight: number;
    most_connects_in_flight: number;
    waiting_connects: Array<() => void>;
    next_fetch: fetch_hold_control | null;
    flaky_root: string;
    flaky_fails_next: boolean;
    release_waiting: () => void;
};

const create_connector_state = (): connector_test_state => {
    const state: connector_test_state = {
        connects_in_flight: 0,
        most_connects_in_flight: 0,
        waiting_connects: [],
        next_fetch: null,
        flaky_root: '',
        flaky_fails_next: false,
        release_waiting: () => {
            for (const release of state.waiting_connects.splice(0)) release();
        },
    };
    return state;
};

// Builds test connectors on a per-server registry over the fixture's isolated state.
const register_test_connectors = (registry: ReturnType<typeof create_connector_registry>, state: connector_test_state): void => {
    // Connects wait until a second connect is in flight, as two first syncs racing over a slow
    // network would. A connect that stays alone returns after 500 ms instead.
    registry.register('test_slow_docs', (connector_config) => {
        const connector = registry.load('docs', connector_config);
        const connect = connector.connect.bind(connector);
        connector.connect = async (options) => {
            state.connects_in_flight += 1;
            state.most_connects_in_flight = Math.max(state.most_connects_in_flight, state.connects_in_flight);
            await new Promise<void>((resolve) => {
                let done = false;
                let timer: ReturnType<typeof setTimeout> | undefined;
                const finish = () => {
                    if (done) return;
                    done = true;
                    if (timer) clearTimeout(timer);
                    const index = state.waiting_connects.indexOf(finish);
                    if (index >= 0) state.waiting_connects.splice(index, 1);
                    resolve();
                };
                state.waiting_connects.push(finish);
                if (state.waiting_connects.length >= 2) {
                    for (const release of [...state.waiting_connects]) release();
                } else {
                    timer = setTimeout(finish, 500);
                    timer.unref?.();
                }
            });
            state.connects_in_flight -= 1;
            return connect(options);
        };
        return connector;
    });

    // The docs connector over release_documents, whose next sync waits in state.next_fetch's hold
    // before it fetches.
    registry.register('test_gated_docs', () => {
        const connector = registry.load('docs');
        const connect = connector.connect.bind(connector);
        connector.connect = () => connect({ documents: release_documents });
        const sync = connector.sync.bind(connector);
        connector.sync = async function* (params) {
            const hold = state.next_fetch;
            state.next_fetch = null;
            if (hold) await hold.hold();
            yield* sync(params);
        };
        return connector;
    });

    // A local source of two TypeScript files, one calling the other, written under the test's
    // directory. Its connector's next sync fails right after the store applied its first file, as
    // a source that drops part way would.
    registry.register('test_flaky_local', () => {
        const connector = registry.load('local', { root: state.flaky_root });
        const sync = connector.sync.bind(connector);
        connector.sync = async function* (params) {
            const failing = state.flaky_fails_next;
            state.flaky_fails_next = false;
            for await (const item of sync(params)) {
                yield item;
                if (failing) throw new Error('source page 2 unavailable');
            }
        };
        return connector;
    });
};

// How a test reaches a server: its configuration, the client's credentials, the store the
// client's project writes go to, and this fixture's isolated connector state.
type mode = { config: server_config; auth: Record<string, string>; store: (app: long_memory_app) => long_memory; state: connector_test_state };

const legacy_config = (directory: string): server_config => ({
    host: '127.0.0.1',
    port: 0,
    api_key,
    control_db_path: null,
    mcp_http: true,
    max_payload_size: 1_048_576,
    rate_limit: { enabled: false, window_ms: 60_000, max_requests: 100 },
    log_auth: false,
    telemetry: false,
    allowed_origins: [],
    max_active_requests: 64,
    embedding: null,
    memory: { store: 'sqlite', db_path: join(directory, 'memory.db'), tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
});

// A control-mode server whose one user, Alice, writes to her personal space with a token.
const control_config = (directory: string): server_config => ({
    ...legacy_config(directory),
    api_key: null,
    control_db_path: join(directory, 'control.db'),
});

const seed_alice = (path: string): string => {
    const db = new control_db(path);
    db.create_user({ id: 'alice', display_name: 'Alice' });
    const token = db.create_token({ user_id: 'alice', label: 'alice' }).token;
    db.close();
    return token;
};

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

// A server on the mode's databases, and a client that sends each MCP call as its own request.
const start = async ({ config, auth, store, state }: mode) => {
    const registry = create_connector_registry();
    register_test_connectors(registry, state);
    const app = create_long_memory_app({ config, connector_registry: registry });
    const server = createServer(app.handler);
    const base = await listen(server);
    let stopped = false;
    const rpc = async (method: string, params: Record<string, unknown>) => {
        const response = await fetch(`${base}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...auth },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        assert.equal(response.status, 200, `${method} returned HTTP ${response.status}`);
        const text = await response.text();
        const line = text.split('\n').find((entry) => entry.startsWith('data: '));
        const reply = JSON.parse(line ? line.slice('data: '.length) : text) as {
            error?: { message: string };
            result?: { isError?: boolean; content?: Array<{ text?: string }>; contents?: Array<{ text?: string }> };
        };
        assert.equal(reply.error, undefined, `${method} failed: ${reply.error?.message}`);
        return reply.result;
    };
    return {
        // Calls a tool that must succeed and returns its reply.
        tool: async (name: string, args: Record<string, unknown>): Promise<unknown> => {
            const result = await rpc('tools/call', { name, arguments: args });
            assert.notEqual(result?.isError, true, `${name} failed: ${result?.content?.[0]?.text}`);
            return JSON.parse(result?.content?.[0]?.text ?? '');
        },
        // Calls a tool that must fail and returns its error text.
        failing_tool: async (name: string, args: Record<string, unknown>): Promise<string> => {
            const result = await rpc('tools/call', { name, arguments: args });
            assert.equal(result?.isError, true, `${name} must fail`);
            return result?.content?.[0]?.text ?? '';
        },
        resource: async (uri: string): Promise<unknown> => JSON.parse((await rpc('resources/read', { uri }))?.contents?.[0]?.text ?? ''),
        store: () => store(app),
        stop: async () => {
            if (stopped) return;
            stopped = true;
            state.next_fetch?.release();
            state.next_fetch = null;
            state.release_waiting();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await app.close();
        },
    };
};

type client = Awaited<ReturnType<typeof start>>;

const task_statuses = ['open', 'active', 'blocked', 'completed', 'resolved', 'stale'] as const;

// One walk through the task statuses that makes every change from one status to another exactly
// once (an Eulerian circuit of the complete directed graph on the statuses), starting at open.
const every_status_change = (): string[] => {
    const unused = new Map<string, string[]>(task_statuses.map((status) => [status, task_statuses.filter((other) => other !== status)]));
    const path: string[] = [task_statuses[0]];
    const walk: string[] = [];
    while (path.length) {
        const next = unused.get(path[path.length - 1])?.shift();
        if (next) path.push(next);
        else walk.push(...path.splice(-1));
    }
    return walk.reverse();
};

// Every MCP project write whose effect on project state a replay has to reproduce: a decision
// replaced by a later one on its topic, one task through every status change, a task started in
// each status, and a task finished in each finished status.
const write_project = async (client: client) => {
    const decide = (reason: string) => client.tool('longmemory_remember_decision', { project_id: 'roadmap', decision: 'Use SQLite.', reason });
    const task = (name: string, status: string, step: number) =>
        client.tool('longmemory_update_task_state', { project_id: 'roadmap', task: name, status, what_changed: `${name} is ${status} (step ${step})` });
    await decide('It ships with the runtime.');
    await decide('It ships with the runtime and needs no server.');
    const walk = every_status_change();
    assert.equal(walk.length, task_statuses.length * (task_statuses.length - 1) + 1);
    for (const [step, status] of walk.entries()) await task('Ship v2', status, step);
    for (const status of task_statuses) await task(`Start ${status}`, status, 0);
    for (const status of ['completed', 'resolved', 'stale']) {
        await task(`Finish ${status}`, 'open', 0);
        await task(`Finish ${status}`, status, 1);
    }
    await client.tool('longmemory_ingest', { project_id: 'roadmap', text: 'The release train leaves every second Thursday.', source: 'test' });
};

// The project reads an agent makes: the project resources, the code graph of the two functions the
// flaky source below holds, and the conflicts. Each is compared without the keys a rebuild cannot
// reproduce: the time a project state was built, recall scores, which decay with the time of the
// read, and the linked sources, which live only in the server's memory until a sync links a
// connector again.
const unreproducible_keys = new Set(['created_at', 'updated_at', 'score', 'linked_sources']);
const read_project = async (client: client) => {
    const reads: Record<string, unknown> = {};
    for (const name of ['summary', 'current-context', 'decisions', 'tasks']) reads[name] = await client.resource(`longmemory://project/roadmap/${name}`);
    for (const query of ['alphaRelease', 'betaRelease']) reads[`code ${query}`] = await client.tool('longmemory_code_graph', { project_id: 'roadmap', action: 'search', query });
    reads['code callers betaRelease'] = await client.tool('longmemory_code_graph', { project_id: 'roadmap', action: 'callers', symbol: 'betaRelease' });
    reads.conflicts = await client.tool('longmemory_report_conflicts', { project_id: 'roadmap' });
    return JSON.parse(JSON.stringify(reads, (key, value: unknown) => unreproducible_keys.has(key) ? undefined : value)) as Record<string, unknown>;
};

type summary = { open_tasks: string[]; current_decisions: string[] };

// Makes write's project writes, then reads the project, restarts the server on the same databases
// and reads it again. Every read from the kept project state must equal the restarted server's;
// returns the restarted server's summary.
const assert_kept_reads_equal_restart = async (mode: mode, write: (client: client, state: connector_test_state) => Promise<void>): Promise<summary> => {
    let client = await start(mode);
    try {
        await write(client, mode.state);
        const kept = await read_project(client);
        await client.stop();
        client = await start(mode);
        const rebuilt = await read_project(client);
        for (const name of Object.keys(rebuilt)) {
            assert.deepEqual(kept[name], rebuilt[name], `the ${name} read from kept project state must equal the ${name} a restarted server reads`);
        }
        return rebuilt.summary as summary;
    } finally {
        await client.stop();
    }
};

// Holds the next import into store until a later import has finished, as a slow embedding would,
// so the write that started first finishes last. A later write that waits for the held one, as a
// serialized write does, cannot finish first, so the hold also ends after 500 ms. Resolves once
// the held import has started.
const hold_next_import = (store: long_memory): Promise<void> => {
    const original = store.applyImportPlan.bind(store);
    let release = () => { };
    const released = new Promise<void>((resolve) => { release = resolve; });
    let started = () => { };
    const held = new Promise<void>((resolve) => { started = resolve; });
    let holding = true;
    store.applyImportPlan = async (plan) => {
        if (holding) {
            holding = false;
            started();
            const timer = setTimeout(release, 500);
            timer.unref?.();
            try {
                await released;
            } finally {
                clearTimeout(timer);
            }
            return original(plan);
        }
        const result = await original(plan);
        release();
        return result;
    };
    return held;
};

type tool_call = [name: string, args: Record<string, unknown>];

// After seed, two overlapping MCP writes into the project: first starts, its import is held, then
// second runs and finishes while first still waits.
const overlapping = (seed: tool_call, first: tool_call, second: tool_call) => async (client: client) => {
    await client.tool(...seed);
    const held = hold_next_import(client.store());
    const one = client.tool(...first);
    await held;
    await Promise.all([one, client.tool(...second)]);
};

const decision = (text: string): tool_call => ['longmemory_remember_decision', { project_id: 'roadmap', decision: text, reason: 'recorded by the test' }];
const task_state = (status: string): tool_call => ['longmemory_update_task_state', { project_id: 'roadmap', task: 'Ship v2', status, what_changed: `Ship v2 is ${status}` }];

const in_directory = async (run: (directory: string) => Promise<void>) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-mcp-project-reads-'));
    try {
        await run(directory);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
};

const legacy_mode = (directory: string): mode => ({ config: legacy_config(directory), auth: { 'x-api-key': api_key }, store: (app) => app.memory, state: create_connector_state() });

test('legacy mode: every project read after a run of MCP writes equals what a restarted server reads', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(legacy_mode(directory), write_project);
    assert.deepEqual(summary.open_tasks, ['Ship v2', 'Start open', 'Start active', 'Start blocked'], 'only unfinished tasks are open');
    assert.deepEqual(summary.current_decisions, ['Use SQLite.']);
}));

test('legacy mode: decisions on two topics written at once, the first started finishing last, read as a restarted server reads them', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(legacy_mode(directory), overlapping(decision('Seed decision.'), decision('Slow decision A.'), decision('Fast decision B.')));
    assert.deepEqual(summary.current_decisions, ['Seed decision.', 'Slow decision A.', 'Fast decision B.']);
}));

test('legacy mode: a task completed and reopened at once, the completion finishing last, reads as a restarted server reads it', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(legacy_mode(directory), overlapping(task_state('open'), task_state('completed'), task_state('open')));
    assert.deepEqual(summary.open_tasks, ['Ship v2'], 'the task was reopened after it was completed');
}));

// Two overlapping first longmemory_sync_connector calls for one connector into one project.
const assert_overlapping_first_syncs = async (mode: mode) => {
    const state = mode.state;
    state.connects_in_flight = 0;
    state.most_connects_in_flight = 0;
    state.waiting_connects = [];
    const client = await start(mode);
    try {
        await client.tool(...decision('Seed decision.'));
        const sync = () => client.tool('longmemory_sync_connector', { project_id: 'roadmap', connector_id: 'test_slow_docs' });
        await Promise.all([sync(), sync()]);
        assert.equal(state.most_connects_in_flight, 2, 'both first syncs must connect at the same time');
        const summary = await client.resource('longmemory://project/roadmap/summary') as { linked_sources: Array<{ connector_id: string }> };
        assert.deepEqual(summary.linked_sources.map((source) => source.connector_id), ['test_slow_docs'], 'the connector must be linked once');
    } finally {
        state.release_waiting();
        await client.stop();
        state.connects_in_flight = 0;
    }
};

test('legacy mode: two overlapping first syncs of one connector both succeed and link it once', () => in_directory(async (directory) => {
    await assert_overlapping_first_syncs(legacy_mode(directory));
}));

// Three documents, so a sync of the gated connector imports three.
const release_documents: SourceDocument[] = [1, 2, 3].map((index) => ({
    id: `release-note-${index}`, source_type: 'document', external_id: `release-note-${index}`, url: null, title: `Release note ${index}`, author: null,
    created_at: 1_790_000_000_000, updated_at: 1_790_000_000_000, fetched_at: 1_790_000_000_000,
    content: `# Release note ${index}\n\nThe release ships feature ${index}.\n`, metadata: {}, permissions: public_permission(), version: '1', checksum: `release-note-${index}-v1`,
}));

// A source fetch the test holds until it calls release(), or for 2 s at most. A write that waits
// for the held sync, as one queued behind it would, cannot let the test release it first, so the
// hold then ends by itself and ended_by() says so.
const fetch_hold = (): fetch_hold_control => {
    let release = () => { };
    const released = new Promise<'release'>((resolve) => { release = () => resolve('release'); });
    let started = () => { };
    const holding = new Promise<void>((resolve) => { started = resolve; });
    let ended_by: 'release' | 'timeout' | null = null;
    const hold = async () => {
        started();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            ended_by = await Promise.race([
                released,
                new Promise<'timeout'>((resolve) => {
                    timer = setTimeout(() => resolve('timeout'), 2_000);
                    timer.unref?.();
                }),
            ]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    };
    return { hold, holding, release, ended_by: () => ended_by };
};

// A connector sync into the project, held while it fetches, and MCP writes made meanwhile: a
// decision, a task finished and a note. The writes must finish while the sync still fetches.
const writes_during_a_sync = async (client: client, state: connector_test_state) => {
    await client.tool(...task_state('open'));
    const fetch = fetch_hold();
    state.next_fetch = fetch;
    const syncing = client.tool('longmemory_sync_connector', { project_id: 'roadmap', connector_id: 'test_gated_docs', dry_run: false });
    try {
        await fetch.holding;
        await client.tool(...decision('Decided during the sync.'));
        await client.tool(...task_state('completed'));
        await client.tool('longmemory_ingest', { project_id: 'roadmap', text: 'The release notes moved to the wiki.', source: 'test' });
        fetch.release();
        await syncing;
        assert.equal(fetch.ended_by(), 'release', 'the writes must finish while the sync is still fetching, not wait for the sync');
    } finally {
        state.next_fetch = null;
        fetch.release();
        await syncing.catch(() => undefined);
    }
};

test('legacy mode: writes during a connector sync finish without waiting for it, and every read then equals a restarted server\'s', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(legacy_mode(directory), writes_during_a_sync);
    assert.deepEqual(summary.current_decisions, ['Decided during the sync.']);
    assert.deepEqual(summary.open_tasks, [], 'the task finished during the sync');
}));

// A sync of the flaky source that fails after importing one file, then one that succeeds.
const failed_then_successful_sync = async (client: client, state: connector_test_state) => {
    await client.tool(...decision('Seed decision.'));
    const sync = { project_id: 'roadmap', connector_id: 'test_flaky_local', dry_run: false };
    state.flaky_fails_next = true;
    try {
        assert.match(await client.failing_tool('longmemory_sync_connector', sync), /source page 2 unavailable/, 'the sync must fail with the source\'s error');
        const next = await client.tool('longmemory_sync_connector', sync) as { unchanged: number };
        assert.ok(next.unchanged > 0, 'the cursor the failed sync advanced must make the next sync skip the file it imported');
    } finally {
        state.flaky_fails_next = false;
    }
};

// Every read after a failed then a successful sync must equal a restarted server's, and a server
// started once more must find both files' functions, so the comparison is not of two empty graphs.
const assert_failed_sync_reads_equal_restart = async (mode: mode, directory: string) => {
    mode.state.flaky_root = join(directory, 'source');
    mkdirSync(mode.state.flaky_root);
    writeFileSync(join(mode.state.flaky_root, 'alpha.ts'), 'export function alphaRelease(): number {\n    return betaRelease() + 1;\n}\n');
    writeFileSync(join(mode.state.flaky_root, 'beta.ts'), 'export function betaRelease(): number {\n    return 2;\n}\n');
    await assert_kept_reads_equal_restart(mode, failed_then_successful_sync);
    const client = await start(mode);
    try {
        const reads = await read_project(client);
        for (const query of ['alphaRelease', 'betaRelease']) {
            assert.ok((reads[`code ${query}`] as { symbols: unknown[] }).symbols.length > 0, `a restarted server must find ${query}`);
        }
    } finally {
        await client.stop();
    }
};

test('legacy mode: after a sync that fails part way and a successful one, every read equals a restarted server\'s', () => in_directory(async (directory) => {
    await assert_failed_sync_reads_equal_restart(legacy_mode(directory), directory);
}));

// Alice, the one user of a control-mode server, writing to her personal space with her token.
const control_mode = (directory: string): mode => {
    const token = seed_alice(join(directory, 'control.db'));
    return {
        config: control_config(directory),
        auth: { authorization: `Bearer ${token}` },
        store: (app) => {
            const auth = app.catalog.authenticate_token(token);
            if (!auth.ok) throw new Error(`the test token did not authenticate: ${auth.code}`);
            return app.catalog.memory_for(app.catalog.spaces(auth.identity)[0]);
        },
        state: create_connector_state(),
    };
};

test('control mode: every project read after a run of MCP writes equals what a restarted server reads', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(control_mode(directory), write_project);
    assert.deepEqual(summary.open_tasks, ['Ship v2', 'Start open', 'Start active', 'Start blocked'], 'only unfinished tasks are open');
    assert.deepEqual(summary.current_decisions, ['Use SQLite.']);
}));

test('control mode: decisions on two topics written at once, the first started finishing last, read as a restarted server reads them', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(control_mode(directory), overlapping(decision('Seed decision.'), decision('Slow decision A.'), decision('Fast decision B.')));
    assert.deepEqual(summary.current_decisions, ['Seed decision.', 'Slow decision A.', 'Fast decision B.']);
}));

test('control mode: a task completed and reopened at once, the completion finishing last, reads as a restarted server reads it', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(control_mode(directory), overlapping(task_state('open'), task_state('completed'), task_state('open')));
    assert.deepEqual(summary.open_tasks, ['Ship v2'], 'the task was reopened after it was completed');
}));

test('control mode: two overlapping first syncs of one connector both succeed and link it once', () => in_directory(async (directory) => {
    await assert_overlapping_first_syncs(control_mode(directory));
}));

test('control mode: writes during a connector sync finish without waiting for it, and every read then equals a restarted server\'s', () => in_directory(async (directory) => {
    const summary = await assert_kept_reads_equal_restart(control_mode(directory), writes_during_a_sync);
    assert.deepEqual(summary.current_decisions, ['Decided during the sync.']);
    assert.deepEqual(summary.open_tasks, [], 'the task finished during the sync');
}));

test('control mode: after a sync that fails part way and a successful one, every read equals a restarted server\'s', () => in_directory(async (directory) => {
    await assert_failed_sync_reads_equal_restart(control_mode(directory), directory);
}));
