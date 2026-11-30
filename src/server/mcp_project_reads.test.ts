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
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create_long_memory_app } from './app.js';
import type { server_config } from './config.js';

const api_key = 'test-key';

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

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

// A server on the databases in directory, and a client that sends each MCP call as its own request.
const start = async (config: server_config, auth: Record<string, string>) => {
    const app = create_long_memory_app({ config });
    const server = createServer(app.handler);
    const base = await listen(server);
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
        tool: async (name: string, args: Record<string, unknown>) => {
            const result = await rpc('tools/call', { name, arguments: args });
            assert.notEqual(result?.isError, true, `${name} failed: ${result?.content?.[0]?.text}`);
        },
        resource: async (uri: string): Promise<unknown> => JSON.parse((await rpc('resources/read', { uri }))?.contents?.[0]?.text ?? ''),
        stop: async () => {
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

// The project reads an agent makes. Each is compared without the keys a rebuild cannot reproduce:
// the time a project state was built, and recall scores, which decay with the time of the read.
const read_project = async (client: client) => {
    const reads: Record<string, unknown> = {};
    for (const name of ['summary', 'current-context', 'decisions', 'tasks']) reads[name] = await client.resource(`longmemory://project/roadmap/${name}`);
    return JSON.parse(JSON.stringify(reads, (key, value: unknown) => key === 'created_at' || key === 'updated_at' || key === 'score' ? undefined : value)) as Record<string, unknown>;
};

const assert_reads_survive_restart = async (config: server_config, auth: Record<string, string>) => {
    let client = await start(config, auth);
    try {
        await write_project(client);
        const kept = await read_project(client);
        await client.stop();
        client = await start(config, auth);
        const rebuilt = await read_project(client);
        for (const name of Object.keys(rebuilt)) {
            assert.deepEqual(kept[name], rebuilt[name], `the ${name} read from kept project state must equal the ${name} a restarted server reads`);
        }
        const summary = rebuilt.summary as { open_tasks: string[]; current_decisions: string[] };
        assert.deepEqual(summary.open_tasks, ['Ship v2', 'Start open', 'Start active', 'Start blocked'], 'only unfinished tasks are open');
        assert.deepEqual(summary.current_decisions, ['Use SQLite.']);
    } finally {
        await client.stop();
    }
};

test('legacy mode: every project read after a run of MCP writes equals what a restarted server reads', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-mcp-project-reads-'));
    try {
        await assert_reads_survive_restart(legacy_config(directory), { 'x-api-key': api_key });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
