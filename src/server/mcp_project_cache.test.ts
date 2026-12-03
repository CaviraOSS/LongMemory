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
 *  file  : src/server/mcp_project_cache.test.ts
 *  usage : verifies that control-mode MCP requests share project state safely
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { control_db } from '../control/control_db.js';
import { project_memory } from '../core/project/project_memory.js';
import { create_long_memory_app } from './app.js';
import type { server_config } from './config.js';

const config_for = (directory: string): server_config => ({
    host: '127.0.0.1',
    port: 0,
    api_key: null,
    control_db_path: join(directory, 'control.db'),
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

// Alice and Bob are both members of team core and Carol is its viewer; each has a personal space.
const seed_control = (path: string) => {
    const db = new control_db(path);
    db.create_user({ id: 'alice', display_name: 'Alice' });
    db.create_user({ id: 'bob', display_name: 'Bob' });
    db.create_user({ id: 'carol', display_name: 'Carol' });
    db.create_team({ id: 'core', name: 'Core' });
    db.add_member('core', 'alice', 'member');
    db.add_member('core', 'bob', 'member');
    db.add_member('core', 'carol', 'viewer');
    const alice = db.create_token({ user_id: 'alice', label: 'alice' });
    const bob = db.create_token({ user_id: 'bob', label: 'bob' });
    const carol = db.create_token({ user_id: 'carol', label: 'carol' });
    db.close();
    return { alice: alice.token, alice_token_id: alice.id, bob: bob.token, carol: carol.token };
};

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

// A control-mode server with MCP over HTTP on databases in directory.
const start_app = async (directory: string) => {
    const app = create_long_memory_app({ config: config_for(directory) });
    const server = createServer(app.handler);
    const base = await listen(server);
    return {
        app,
        base,
        stop: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await app.close();
        },
    };
};

type rpc_reply = {
    error?: { message: string };
    result?: { isError?: boolean; content?: Array<{ text?: string }>; contents?: Array<{ text?: string }> };
};

// One MCP request as an agent host sends it: a fresh JSON-RPC call carrying the bearer token.
const rpc = async (base: string, token: string, method: string, params: Record<string, unknown>, space?: string) => {
    const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${token}`,
            ...(space ? { 'x-longmemory-space': space } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await response.text();
    const line = text.split('\n').find((entry) => entry.startsWith('data: '));
    return { status: response.status, reply: JSON.parse(line ? line.slice('data: '.length) : text) as rpc_reply };
};

type tool_reply = { memory_id: string; items?: Array<{ node: { id: string } }> };

// A tool call that must succeed, returning the tool's JSON reply.
const tool = async (base: string, token: string, name: string, args: Record<string, unknown>): Promise<tool_reply> => {
    const { status, reply } = await rpc(base, token, 'tools/call', { name, arguments: args });
    assert.equal(status, 200, `${name} returned HTTP ${status}`);
    assert.equal(reply.error, undefined, `${name} failed: ${reply.error?.message}`);
    const text = reply.result?.content?.[0]?.text ?? '';
    assert.notEqual(reply.result?.isError, true, `${name} failed: ${text}`);
    return JSON.parse(text) as tool_reply;
};

type decisions_reply = { project_missing?: boolean; decisions: Array<{ memory_id: string; decision: string }> };

// The project's decisions as the decisions resource reports them, read in the given space.
const decisions = async (base: string, token: string, project_id: string, space?: string): Promise<decisions_reply> => {
    const { status, reply } = await rpc(base, token, 'resources/read', { uri: `longmemory://project/${project_id}/decisions` }, space);
    assert.equal(status, 200, `the decisions resource returned HTTP ${status}`);
    assert.equal(reply.error, undefined, `the decisions resource failed: ${reply.error?.message}`);
    return JSON.parse(reply.result?.contents?.[0]?.text ?? '') as decisions_reply;
};

const decide = (base: string, token: string, project_id: string, decision: string, space?: string) =>
    tool(base, token, 'longmemory_remember_decision', { project_id, decision, reason: 'recorded by the test', ...(space ? { space } : {}) });

const decision_texts = (reply: decisions_reply) => reply.decisions.map((item) => item.decision).sort();

// Counts how often any request builds a project manager's state from the store: each
// createProject or openProject call on a new manager lists the worlds and replays the project.
const count_project_builds = (t: TestContext) => {
    const create = t.mock.method(project_memory.prototype, 'createProject');
    const open = t.mock.method(project_memory.prototype, 'openProject');
    return () => create.mock.callCount() + open.mock.callCount();
};

const fixture = async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-mcp-project-cache-'));
    const tokens = seed_control(join(directory, 'control.db'));
    const server = await start_app(directory);
    return { directory, tokens, server, remove: () => rmSync(directory, { recursive: true, force: true }) };
};

test('control mode: a second MCP save by the same user reuses the project state the first one built, and recall finds both', async (t) => {
    const f = await fixture();
    const builds = count_project_builds(t);
    try {
        const first = await tool(f.server.base, f.tokens.alice, 'longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        const second = await tool(f.server.base, f.tokens.alice, 'longmemory_ingest', { text: 'The billing export runs on the first day of each month.', source: 'test' });
        assert.equal(builds(), 1, 'the second save must reuse the project state, not replay the project from the store again');

        const deploy = await tool(f.server.base, f.tokens.alice, 'longmemory_recall', { query: 'When does the staging deploy window open?', mode: 'associative', token_budget: 1024 });
        assert.ok(deploy.items?.some((item) => item.node.id === first.memory_id), 'the next request\'s recall must find the first save');
        const billing = await tool(f.server.base, f.tokens.alice, 'longmemory_recall', { query: 'When does the billing export run?', mode: 'associative', token_budget: 1024 });
        assert.ok(billing.items?.some((item) => item.node.id === second.memory_id), 'the next request\'s recall must find the save made through the reused state');
    } finally {
        await f.server.stop();
        f.remove();
    }
});

test('control mode: two users with the same project id never see each other\'s project state or memories', async () => {
    const f = await fixture();
    const { base } = f.server;
    try {
        const alice_decision = await decide(base, f.tokens.alice, 'roadmap', 'Alice ships the private beta first.');
        const bob_before = await decisions(base, f.tokens.bob, 'roadmap');
        assert.equal(bob_before.project_missing, true, 'Bob has no roadmap project of his own yet, so Alice\'s must not be served to him');
        assert.deepEqual(bob_before.decisions, []);

        const bob_decision = await decide(base, f.tokens.bob, 'roadmap', 'Bob ships the public launch first.');
        assert.deepEqual(decision_texts(await decisions(base, f.tokens.alice, 'roadmap')), ['Alice ships the private beta first.']);
        assert.deepEqual(decision_texts(await decisions(base, f.tokens.bob, 'roadmap')), ['Bob ships the public launch first.']);

        const bob_recall = await tool(base, f.tokens.bob, 'longmemory_recall', { query: 'What ships first?', mode: 'associative', token_budget: 1024, project_id: 'roadmap' });
        const bob_ids = (bob_recall.items ?? []).map((item) => item.node.id);
        assert.ok(!bob_ids.includes(alice_decision.memory_id), 'Bob\'s recall must not return Alice\'s memory');
        assert.ok(bob_ids.includes(bob_decision.memory_id), 'Bob\'s recall must return his own memory');
    } finally {
        await f.server.stop();
        f.remove();
    }
});

test('control mode: team members share one project state, see each other\'s writes, and match a rebuilt state', async (t) => {
    const f = await fixture();
    const builds = count_project_builds(t);
    const { base } = f.server;
    try {
        await decide(base, f.tokens.alice, 'roadmap', 'Freeze the API on Friday.', 'team:core');
        assert.deepEqual(decision_texts(await decisions(base, f.tokens.bob, 'roadmap', 'team:core')), ['Freeze the API on Friday.'],
            'Bob must see the decision Alice made in the team space on his next request');
        await decide(base, f.tokens.bob, 'roadmap', 'Cut the release branch on Monday.', 'team:core');
        const cached = await decisions(base, f.tokens.alice, 'roadmap', 'team:core');
        assert.deepEqual(decision_texts(cached), ['Cut the release branch on Monday.', 'Freeze the API on Friday.']);
        assert.equal(builds(), 1, 'both members must use the one project state built for the team space');

        // A restarted server replays the project from the store; it must report what the shared state reported.
        await f.server.stop();
        f.server = await start_app(f.directory);
        assert.deepEqual(await decisions(f.server.base, f.tokens.alice, 'roadmap', 'team:core'), cached);
    } finally {
        await f.server.stop();
        f.remove();
    }
});

test('control mode: a team viewer reads through the project state a member built and still cannot write', async (t) => {
    const f = await fixture();
    const builds = count_project_builds(t);
    const { base } = f.server;
    try {
        const decided = await decide(base, f.tokens.alice, 'roadmap', 'Freeze the API on Friday.', 'team:core');
        assert.deepEqual(decision_texts(await decisions(base, f.tokens.carol, 'roadmap', 'team:core')), ['Freeze the API on Friday.']);
        const recalled = await tool(base, f.tokens.carol, 'longmemory_recall', { query: 'When is the API frozen?', mode: 'associative', token_budget: 1024, project_id: 'roadmap', space: 'team:core' });
        assert.ok(recalled.items?.some((item) => item.node.id === decided.memory_id), 'the viewer must recall the member\'s memory');
        assert.equal(builds(), 1, 'the viewer\'s reads must use the project state the member built');

        for (const [name, args] of [
            ['longmemory_remember_decision', { project_id: 'roadmap', decision: 'Carol writes a decision.', reason: 'test', space: 'team:core' }],
            ['longmemory_update_task_state', { project_id: 'roadmap', task: 'Carol writes a task.', status: 'open', space: 'team:core' }],
            ['longmemory_ingest', { project_id: 'roadmap', text: 'Carol writes a fact.', source: 'test', space: 'team:core' }],
        ] as const) {
            const write = await rpc(base, f.tokens.carol, 'tools/call', { name, arguments: args });
            assert.equal(write.reply.result?.isError, true, `a viewer's ${name} must be refused`);
            assert.match(write.reply.result?.content?.[0]?.text ?? '', /space is not writable: team:core/);
        }
        assert.deepEqual(decision_texts(await decisions(base, f.tokens.alice, 'roadmap', 'team:core')), ['Freeze the API on Friday.'], 'a refused write must leave the shared state unchanged');
    } finally {
        await f.server.stop();
        f.remove();
    }
});

test('control mode: a removed team member and a revoked token lose access on the next MCP request although the project state is shared', async () => {
    const f = await fixture();
    const { base } = f.server;
    try {
        await decide(base, f.tokens.alice, 'roadmap', 'Freeze the API on Friday.', 'team:core');
        await decide(base, f.tokens.bob, 'roadmap', 'Cut the release branch on Monday.', 'team:core');

        const control = new control_db(join(f.directory, 'control.db'));
        control.remove_member('core', 'bob');
        const bob_write = await rpc(base, f.tokens.bob, 'tools/call', { name: 'longmemory_remember_decision', arguments: { project_id: 'roadmap', decision: 'Bob writes after removal.', reason: 'test', space: 'team:core' } });
        assert.equal(bob_write.reply.result?.isError, true, 'a removed member must not write to the team space');
        assert.match(bob_write.reply.result?.content?.[0]?.text ?? '', /no access to space: team:core/);
        const bob_read = await rpc(base, f.tokens.bob, 'resources/read', { uri: 'longmemory://project/roadmap/decisions' }, 'team:core');
        assert.equal(bob_read.status, 403, 'a removed member must not read the team space');

        control.revoke_token(f.tokens.alice_token_id);
        control.close();
        const alice_read = await rpc(base, f.tokens.alice, 'resources/read', { uri: 'longmemory://project/roadmap/decisions' }, 'team:core');
        assert.equal(alice_read.status, 401, 'a revoked token must be rejected on the next request');
    } finally {
        await f.server.stop();
        f.remove();
    }
});

test('control mode: concurrent first MCP saves build the project state once and both land in it', async (t) => {
    const f = await fixture();
    const builds = count_project_builds(t);
    const { base } = f.server;
    try {
        await Promise.all([
            decide(base, f.tokens.alice, 'roadmap', 'Freeze the API on Friday.'),
            decide(base, f.tokens.alice, 'roadmap', 'Cut the release branch on Monday.'),
        ]);
        assert.equal(builds(), 1, 'two saves that miss at once must share one build of the project state');
        assert.deepEqual(decision_texts(await decisions(base, f.tokens.alice, 'roadmap')), ['Cut the release branch on Monday.', 'Freeze the API on Friday.']);
    } finally {
        await f.server.stop();
        f.remove();
    }
});

test('control mode: the app closes the shared project state once', async (t) => {
    const f = await fixture();
    const closed = t.mock.method(project_memory.prototype, 'close');
    try {
        await decide(f.server.base, f.tokens.alice, 'roadmap', 'Freeze the API on Friday.');
        await decide(f.server.base, f.tokens.alice, 'roadmap', 'Freeze the API on Friday.', 'team:core');
        assert.equal(closed.mock.callCount(), 0, 'a finished request must not close the project state it shares');
        await Promise.all([f.server.app.close(), f.server.app.close()]);
        assert.equal(closed.mock.callCount(), 2, 'closing the app must close each shared project state once');
    } finally {
        await f.server.stop();
        f.remove();
    }
});
