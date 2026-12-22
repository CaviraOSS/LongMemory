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
 *  file  : src/server/control_mode.test.ts
 *  usage : verifies token authentication and space-aware HTTP routes
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { control_db } from '../control/control_db.js';
import { create_long_memory_app, type long_memory_app } from './app.js';
import type { server_config } from './config.js';

type tokens = { alice: string; bob: string; viewer: string; revoked: string };

const test_config = (overrides: Partial<server_config> = {}): server_config => ({
    host: '127.0.0.1',
    port: 0,
    api_key: null,
    control_db_path: null,
    mcp_http: false,
    max_payload_size: 1_048_576,
    rate_limit: { enabled: false, window_ms: 60_000, max_requests: 100 },
    log_auth: false,
    telemetry: false,
    allowed_origins: [],
    max_active_requests: 64,
    embedding: null,
    memory: { store: 'sqlite', db_path: ':memory:', tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
    ...overrides,
});

const seed_control = (path: string): tokens => {
    const db = new control_db(path);
    db.create_user({ id: 'alice', display_name: 'Alice' });
    db.create_user({ id: 'bob', display_name: 'Bob' });
    db.create_team({ id: 'core', name: 'Core' });
    db.create_team({ id: 'readers', name: 'Readers' });
    db.add_member('core', 'alice', 'member');
    db.add_member('core', 'bob', 'member');
    db.add_member('readers', 'alice', 'viewer');
    const alice = db.create_token({ user_id: 'alice', label: 'alice' });
    const viewer = db.create_token({ user_id: 'alice', label: 'viewer', default_space: 'team:readers' });
    const bob = db.create_token({ user_id: 'bob', label: 'bob' });
    const revoked = db.create_token({ user_id: 'bob', label: 'revoked' });
    db.revoke_token(revoked.id);
    db.close();
    return { alice: alice.token, bob: bob.token, viewer: viewer.token, revoked: revoked.token };
};

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

const control_fixture = async (overrides: Partial<server_config> = {}) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-control-mode-'));
    const control_path = join(directory, 'control.db');
    const memory_path = join(directory, 'memory.db');
    const tokens = seed_control(control_path);
    const app: long_memory_app = create_long_memory_app({
        config: test_config({
            control_db_path: control_path,
            memory: { store: 'sqlite', db_path: memory_path, tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
            ...overrides,
        }),
    });
    const server = createServer(app.handler);
    const base = await listen(server);
    return {
        app, server, base, tokens, control_path,
        close: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await app.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
};

test('space quota controls require a personal owner or team admin', async () => {
    const f = await control_fixture();
    try {
        const set = (space: string, token: string, body: unknown) => call(f.base, `/v1/space/quota?space=${encodeURIComponent(space)}`, {
            method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
        });
        assert.equal((await set('team:core', f.tokens.alice, { memories: 1, embeddings: null })).status, 403);
        assert.equal((await set('personal', f.tokens.alice, { memories: 1, embeddings: null })).status, 200);
        assert.equal((await post(f.base, '/v1/ingest', { text: 'first', space: 'personal' }, f.tokens.alice)).status, 201);
        const rejected = await post(f.base, '/v1/ingest', { text: 'second', space: 'personal' }, f.tokens.alice);
        assert.equal(rejected.status, 429);
        assert.equal(rejected.body.error.code, 'quota_exceeded');
        const own = await get(f.base, '/v1/space/quota?space=personal', f.tokens.alice);
        assert.equal(own.body.data.used_memories, 1);
        const db = new control_db(f.control_path);
        db.add_member('core', 'alice', 'admin');
        db.close();
        assert.equal((await set('team:core', f.tokens.alice, { memories: 2, embeddings: null })).status, 200);
        assert.equal((await get(f.base, '/v1/space/quota?space=team:core', f.tokens.bob)).status, 403);
    } finally { await f.close(); }
});

test('space audit export enforces membership, administration and node permissions', async () => {
    const f = await control_fixture();
    try {
        const db = new control_db(f.control_path);
        db.add_member('core', 'bob', 'admin');
        db.close();
        const hidden = await post(f.base, '/v1/ingest', { id: 'alice-secret-id', text: 'alice restricted details', space: 'team:core', contract: { source_permission: { scope: 'user_only', user_ids: ['alice'], team_ids: [], project_ids: [], source_id: null } } }, f.tokens.alice);
        assert.equal(hidden.status, 201);
        const visible = await post(f.base, '/v1/ingest', { id: 'shared-id', text: 'shared details', space: 'team:core' }, f.tokens.alice);
        assert.equal(visible.status, 201);
        const denied = await get(f.base, '/v1/space/export?space=team%3Acore', f.tokens.alice);
        assert.equal(denied.status, 403);
        const exported = await get(f.base, '/v1/space/export?space=team%3Acore', f.tokens.bob);
        assert.equal(exported.status, 200);
        assert.ok(JSON.stringify(exported.body).includes('shared-id'));
        assert.ok(exported.body.data.audit.some((entry: any) => entry.affected_node_ids.includes('shared-id')));
        assert.ok(!JSON.stringify(exported.body).includes('alice-secret-id'));
        assert.ok(!JSON.stringify(exported.body).includes('alice restricted details'));
        const personal = await get(f.base, '/v1/space/export?space=personal', f.tokens.bob);
        assert.equal(personal.status, 200);
        assert.ok(!JSON.stringify(personal.body).includes('shared-id'));
        const first = await get(f.base, '/v1/space/export?space=team%3Acore&limit=1', f.tokens.bob);
        assert.ok(!JSON.stringify(first.body).includes('alice-secret-id'));
        assert.equal(first.body.data.next_node_after !== null, true);
        const next = await get(f.base, `/v1/space/export?space=team%3Acore&limit=1&node_after=${first.body.data.next_node_after}&audit_done=1`, f.tokens.bob);
        assert.ok(JSON.stringify(next.body).includes('shared-id'));
        assert.deepEqual(next.body.data.audit, []);
    } finally { await f.close(); }
});

const call = async (base: string, path: string, options: RequestInit = {}) => {
    const response = await fetch(`${base}${path}`, options);
    const body = await response.json() as any;
    return { status: response.status, body, headers: response.headers };
};

const post = (base: string, path: string, body: unknown, token?: string) => call(base, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
});

const get = (base: string, path: string, token?: string, extra: Record<string, string> = {}) => call(base, path, {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
});

const sse_json = (text: string): any => {
    const line = text.split('\n').find((entry) => entry.startsWith('data: '));
    return JSON.parse(line ? line.slice('data: '.length) : text);
};

test('control mode requires a bearer token and advertises the scheme', async () => {
    const f = await control_fixture();
    const response = await fetch(`${f.base}/v1/whoami`);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
    await f.close();
});

test('whoami returns the token identity and its spaces', async () => {
    const f = await control_fixture();
    const result = await get(f.base, '/v1/whoami', f.tokens.alice);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.user_id, 'alice');
    assert.equal(result.body.data.auth_mode, 'token');
    assert.deepEqual(result.body.data.spaces.map((space: any) => space.id), ['personal', 'team:core', 'team:readers']);
    assert.equal(result.body.data.spaces.find((space: any) => space.id === 'team:readers').role, 'viewer');
    await f.close();
});

test('personal memory stays private and team memory is shared', async () => {
    const f = await control_fixture();
    const private_note = await post(f.base, '/v1/ingest', { text: 'alice deployment secret', space: 'personal' }, f.tokens.alice);
    assert.equal(private_note.status, 201);
    assert.equal(private_note.body.data.space, 'personal');

    const bob_personal = await post(f.base, '/v1/recall', { text: 'deployment secret', mode: 'strict', space: 'personal' }, f.tokens.bob);
    assert.equal(bob_personal.status, 200);
    assert.equal(bob_personal.body.data.items.length, 0);

    const team_note = await post(f.base, '/v1/ingest', { text: 'team deployment runbook', space: 'team:core' }, f.tokens.alice);
    assert.equal(team_note.status, 201);
    const alice_team = await post(f.base, '/v1/recall', { text: 'deployment runbook', mode: 'strict', space: 'team:core' }, f.tokens.alice);
    assert.equal(alice_team.status, 200);
    assert.ok(alice_team.body.data.items.length > 0);
    const bob_team = await post(f.base, '/v1/recall', { text: 'deployment runbook', mode: 'strict', space: 'team:core' }, f.tokens.bob);
    assert.equal(bob_team.status, 200);
    assert.ok(bob_team.body.data.items.length > 0);
    assert.equal(bob_team.body.data.space, 'team:core');
    assert.equal(bob_team.body.data.space_label, 'Core');
    await f.close();
});

test('a viewer cannot write and a mismatched user_id fails closed', async () => {
    const f = await control_fixture();
    const viewer = await post(f.base, '/v1/ingest', { text: 'viewer note', space: 'team:readers' }, f.tokens.alice);
    assert.equal(viewer.status, 403);
    assert.equal(viewer.body.error.code, 'space_forbidden');

    const mismatch = await post(f.base, '/v1/ingest', { text: 'bob note', user_id: 'bob', space: 'personal' }, f.tokens.alice);
    assert.equal(mismatch.status, 403);
    assert.equal(mismatch.body.error.code, 'identity_mismatch');
    await f.close();
});

test('a viewer default space rejects implicit writes but still resolves identity', async () => {
    const f = await control_fixture();
    const implicit = await post(f.base, '/v1/ingest', { text: 'viewer implicit write' }, f.tokens.viewer);
    assert.equal(implicit.status, 403);
    assert.equal(implicit.body.error.code, 'space_forbidden');

    const explicit_viewer = await post(f.base, '/v1/ingest', { text: 'viewer explicit write', space: 'team:readers' }, f.tokens.viewer);
    assert.equal(explicit_viewer.status, 403);
    assert.equal(explicit_viewer.body.error.code, 'space_forbidden');

    const personal = await post(f.base, '/v1/ingest', { text: 'viewer personal write', space: 'personal' }, f.tokens.viewer);
    assert.equal(personal.status, 201);
    assert.equal(personal.body.data.space, 'personal');

    const whoami = await get(f.base, '/v1/whoami', f.tokens.viewer);
    assert.equal(whoami.status, 200);
    assert.equal(whoami.body.data.write_space.id, 'team:readers');
    assert.equal(whoami.body.data.read_only, true);
    await f.close();
});

test('whoami with the all header still reports the write default', async () => {
    const f = await control_fixture();
    const result = await get(f.base, '/v1/whoami', f.tokens.alice, { 'x-longmemory-space': 'all' });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.write_space.id, 'personal');
    assert.deepEqual(result.body.data.spaces.map((space: any) => space.id), ['personal', 'team:core', 'team:readers']);
    await f.close();
});

test('a revoked token is rejected with token_revoked', async () => {
    const f = await control_fixture();
    const result = await get(f.base, '/v1/whoami', f.tokens.revoked);
    assert.equal(result.status, 401);
    assert.equal(result.body.error.code, 'token_revoked');
    await f.close();
});

test('space all merges and tags every accessible space', async () => {
    const f = await control_fixture();
    const personal = await post(f.base, '/v1/ingest', { text: 'deployment checklist personal', space: 'personal' }, f.tokens.alice);
    const team = await post(f.base, '/v1/ingest', { text: 'deployment checklist team', space: 'team:core' }, f.tokens.alice);
    assert.equal(personal.status, 201);
    assert.equal(team.status, 201);

    const merged = await post(f.base, '/v1/recall', { text: 'deployment checklist', mode: 'strict', space: 'all' }, f.tokens.alice);
    assert.equal(merged.status, 200);
    assert.equal(merged.body.data.space, 'all');
    assert.deepEqual(merged.body.data.spaces.map((space: any) => space.space), ['personal', 'team:core', 'team:readers']);
    const ids = merged.body.data.items.map((item: any) => item.node.id);
    assert.ok(ids.includes(personal.body.data.node.id));
    assert.ok(ids.includes(team.body.data.node.id));
    await f.close();
});

test('timeline pages filter before slicing and preserve the unpaginated response', async () => {
    const f = await control_fixture();
    try {
        for (const [index, project_id, space] of [
            [1, 'release', 'personal'],
            [2, 'another-project', 'personal'],
            [3, 'release', 'personal'],
            [4, 'release', 'team:core'],
        ] as const) {
            const stored = await post(f.base, '/v1/ingest', {
                text: `Timeline pagination example ${index}`,
                at: 1_767_225_600_000 + index,
                space,
                project_id,
            }, f.tokens.alice);
            assert.equal(stored.status, 201);
        }

        for (const [scope, total] of [['personal', 2], ['all', 3]] as const) {
            const path = `/v1/timeline?space=${scope}&project_id=release`;
            const full = await get(f.base, path, f.tokens.alice);
            assert.equal(full.status, 200);
            assert.ok(full.body.data.trace);
            assert.equal(full.body.data.page, undefined);
            const expected = full.body.data.timeline.entries;
            assert.equal(expected.length, total);
            assert.ok(expected.every((entry: { node: { metadata: { project_id: string } } }) =>
                entry.node.metadata.project_id === 'release'));

            const second = await get(f.base, `${path}&limit=1&offset=1`, f.tokens.alice);
            assert.equal(second.status, 200);
            assert.deepEqual(second.body.data.timeline, { entries: expected.slice(1, 2) });
            assert.deepEqual(second.body.data.page, { limit: 1, offset: 1, total });
            assert.equal(second.body.data.trace, undefined);

            const empty = await get(f.base, `${path}&limit=1&offset=${total}`, f.tokens.alice);
            assert.deepEqual(empty.body.data.timeline.entries, []);
            assert.equal(empty.body.data.page.total, total);

            const sector = Object.entries(expected[1].node.facets).find(([, value]) => value !== null)?.[0] ?? 'semantic';
            const matching = expected.filter((entry: { node: { facets: Record<string, unknown> } }) =>
                (Object.entries(entry.node.facets).find(([, value]) => value !== null)?.[0] ?? 'semantic') === sector);
            const filtered = await get(f.base, `${path}&limit=1&sector=${sector}`, f.tokens.alice);
            assert.deepEqual(filtered.body.data.timeline.entries, matching.slice(0, 1));
            assert.equal(filtered.body.data.page.total, matching.length);

            const reversed = await get(f.base, `${path}&limit=1&order=reverse`, f.tokens.alice);
            assert.equal(reversed.status, 200);
            assert.deepEqual(reversed.body.data.timeline.entries, expected.slice(-1));

            const salient = await get(f.base, `${path}&limit=1&order=salience`, f.tokens.alice);
            assert.equal(salient.status, 200);
            const by_salience = [...expected].sort((a, b) => b.node.state.salience - a.node.state.salience);
            assert.deepEqual(salient.body.data.timeline.entries, by_salience.slice(0, 1));

            const summarized = await get(f.base, `${path}&view=summary&now=1767225600010`, f.tokens.alice);
            assert.equal(summarized.status, 200);
            assert.equal(summarized.body.data.timeline, undefined);
            assert.equal(summarized.body.data.trace, undefined);
            const { summary } = summarized.body.data;
            assert.equal(summary.total, total);
            assert.equal(summary.recent, total);
            assert.equal(summary.average_salience,
                expected.reduce((sum: number, entry: { node: { state: { salience: number } } }) =>
                    sum + entry.node.state.salience, 0) / total);
            assert.equal(summary.sectors.reduce((sum: number, group: { count: number }) => sum + group.count, 0), total);
        }

        for (const invalid of [
            'limit=-1', 'offset=2', 'limit=1&offset=1.5', 'limit=9007199254740992',
            'limit=1&order=unknown', 'order=reverse', 'view=unknown', 'view=summary&limit=1',
        ]) {
            const result = await get(f.base, `/v1/timeline?${invalid}`, f.tokens.alice);
            assert.equal(result.status, 400, invalid);
            assert.equal(result.body.error.code, 'validation_error');
        }
    } finally {
        await f.close();
    }
});

test('legacy mode keeps the API key check', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-legacy-mode-'));
    const app = create_long_memory_app({
        config: test_config({
            api_key: 'legacy-key',
            memory: { store: 'sqlite', db_path: join(directory, 'memory.db'), tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
        }),
    });
    const server = createServer(app.handler);
    const base = await listen(server);
    try {
        const unauthorized = await get(base, '/v1/stats');
        assert.equal(unauthorized.status, 401);
        const stats = await get(base, '/v1/stats', undefined, { 'x-api-key': 'legacy-key' });
        assert.equal(stats.status, 200);
        assert.equal(stats.body.data.closed, false);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await app.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test('/mcp resolves the same token identity', async () => {
    const f = await control_fixture({ mcp_http: true });
    const response = await fetch(`${f.base}/mcp`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${f.tokens.alice}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'longmemory_who_am_i', arguments: {} } }),
    });
    assert.equal(response.status, 200);
    const payload = sse_json(await response.text());
    assert.equal(payload.error, undefined);
    const text = payload.result.content[0].text;
    const view = JSON.parse(text);
    assert.equal(view.user_id, 'alice');
    assert.equal(view.auth_mode, 'token');
    await f.close();
});

const mcp_tool = async (base: string, token: string, name: string, args: Record<string, unknown>) => {
    const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    assert.equal(response.status, 200);
    const payload = sse_json(await response.text());
    assert.equal(payload.error, undefined);
    assert.notEqual(payload.result.isError, true, `${name} failed: ${payload.result.content?.[0]?.text}`);
    return JSON.parse(payload.result.content[0].text);
};

const recall_query = { text: 'When does the staging deploy window open?', mode: 'associative', token_budget: 1024 };
const timeline_path = '/v1/timeline?text=staging%20deploy%20window';

// Every way another user can read through the HTTP defaults: recall and timeline, in the token's
// default space and across all of that user's spaces. The memory id must appear in no response.
const assert_hidden_from = async (base: string, token: string, memory_id: string) => {
    const reads = {
        'recall': await post(base, '/v1/recall', recall_query, token),
        'recall space all': await post(base, '/v1/recall', { ...recall_query, space: 'all' }, token),
        'timeline': await get(base, timeline_path, token),
        'timeline space all': await get(base, `${timeline_path}&space=all`, token),
    };
    for (const [read, result] of Object.entries(reads)) {
        assert.equal(result.status, 200, `${read} returned ${result.status}`);
        assert.ok(!JSON.stringify(result.body).includes(memory_id), `${read} exposed another user's memory ${memory_id}`);
    }
};

test('control mode: a projectless longmemory_ingest is read through the HTTP defaults by its owner and by no other user', async () => {
    const f = await control_fixture({ mcp_http: true });
    try {
        const stored = await mcp_tool(f.base, f.tokens.alice, 'longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        assert.equal(stored.space, 'personal');

        const recall = await post(f.base, '/v1/recall', recall_query, f.tokens.alice);
        assert.equal(recall.status, 200);
        assert.ok(recall.body.data.items.some((item: { node: { id: string } }) => item.node.id === stored.memory_id), 'the owner must recall the memory without a permission context');
        const timeline = await get(f.base, timeline_path, f.tokens.alice);
        assert.equal(timeline.status, 200);
        assert.ok(timeline.body.data.timeline.entries.some((entry: { id: string }) => entry.id === stored.memory_id), 'the owner must see the memory in the timeline without permission parameters');

        await assert_hidden_from(f.base, f.tokens.bob, stored.memory_id);
    } finally {
        await f.close();
    }
});

test('control mode: a memory stored in an explicit project stays hidden from another user through the HTTP defaults', async () => {
    const f = await control_fixture({ mcp_http: true });
    try {
        const stored = await mcp_tool(f.base, f.tokens.alice, 'longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test', project_id: 'alice-only' });
        assert.equal(stored.project_id, 'alice-only');
        await assert_hidden_from(f.base, f.tokens.bob, stored.memory_id);
        // Naming the project does not help either: the project lives in Alice's personal partition.
        const named = await post(f.base, '/v1/recall', { ...recall_query, space: 'all', permission_context: { project_ids: ['alice-only'] } }, f.tokens.bob);
        assert.equal(named.status, 200);
        assert.ok(!JSON.stringify(named.body).includes(stored.memory_id), 'naming another user\'s project must not expose its memories');
    } finally {
        await f.close();
    }
});

test('explain enforces source permissions in shared spaces', async () => {
    const f = await control_fixture();
    try {
        const saved = await post(f.base, '/v1/ingest', { text: 'The database is PostgreSQL.', space: 'team:core', contract: { source_permission: { scope: 'user_only', user_ids: ['alice'], team_ids: [], project_ids: [], source_id: null } } }, f.tokens.alice);
        assert.equal(saved.status, 201);
        const id = encodeURIComponent(saved.body.data.node.id);
        assert.equal((await get(f.base, `/v1/explain/${id}?space=team:core`, f.tokens.alice)).status, 200);
        assert.equal((await get(f.base, `/v1/explain/${id}?space=team:core`, f.tokens.bob)).status, 404);
        assert.equal((await get(f.base, `/v1/explain/${id}?space=all`, f.tokens.bob)).status, 404);
        const publicNode = await post(f.base, '/v1/ingest', { text: 'The database is MySQL.', space: 'team:core' }, f.tokens.alice);
        assert.equal(publicNode.status, 201);
        const publicId = encodeURIComponent(publicNode.body.data.node.id);
        const ownerView = await get(f.base, `/v1/explain/${publicId}?space=team:core`, f.tokens.alice);
        assert.ok(JSON.stringify(ownerView.body.data.incoming_edges).includes(saved.body.data.node.id) || JSON.stringify(ownerView.body.data.outgoing_edges).includes(saved.body.data.node.id));
        const result = await get(f.base, `/v1/explain/${publicId}?space=team:core`, f.tokens.bob);
        assert.equal(result.status, 200);
        assert.equal(JSON.stringify(result.body).includes(saved.body.data.node.id), false);
    } finally { await f.close(); }
});

test('control mode rejects caller-supplied project and source grants in recall and timeline', async () => {
    const f = await control_fixture();
    try {
        for (const permission of [{ scope: 'project', project_ids: ['victimproj'], source_id: null }, { scope: 'source_restricted', project_ids: [], source_id: 'victimsrc' }]) {
            const saved = await post(f.base, '/v1/ingest', { text: `restrictedmarker ${permission.scope}`, space: 'team:core', contract: { source_permission: { ...permission, user_ids: [], team_ids: [] } } }, f.tokens.alice);
            assert.equal(saved.status, 201);
        }
        const malformed = await post(f.base, '/v1/ingest', { text: 'malformed scope', space: 'team:core', contract: { source_permission: { scope: 'source', project_ids: [], source_id: 'victimsrc' } } }, f.tokens.alice);
        assert.equal(malformed.status, 400);
        assert.equal(malformed.body.error.code, 'validation_error');
        const recall = await post(f.base, '/v1/recall', { text: 'restrictedmarker', mode: 'historical', space: 'team:core', permission_context: { project_ids: ['victimproj'], source_ids: ['victimsrc'] } }, f.tokens.bob);
        assert.equal(recall.status, 200);
        assert.equal(JSON.stringify(recall.body).includes('restrictedmarker project') || JSON.stringify(recall.body).includes('restrictedmarker source_restricted'), false);
        const timeline = await get(f.base, '/v1/timeline?space=team:core&permission_project_ids=victimproj&permission_source_ids=victimsrc', f.tokens.bob);
        assert.equal(timeline.status, 200);
        assert.equal(JSON.stringify(timeline.body).includes('restrictedmarker'), false);
    } finally { await f.close(); }
});
