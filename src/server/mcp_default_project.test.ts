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
*  file  : src/server/mcp_default_project.test.ts
*  usage : end-to-end checks that MCP stores and recalls share one default project
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { create_long_memory_app } from './app.js';
import { load_server_config, type server_config } from './config.js';

const api_key = 'test-key';

const test_config = (db_path: string, overrides: Partial<server_config>): server_config => ({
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
    memory: { store: 'sqlite', db_path, tenant_id: 'tenant-1', user_id: 'default', max_context_tokens: 2048 },
    ...overrides,
});

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

// A legacy-mode server with MCP over HTTP and one connected client, as an agent host sees it.
const start = async (overrides: Partial<server_config> = {}) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-mcp-project-'));
    const app = create_long_memory_app({ config: test_config(join(directory, 'memory.db'), overrides) });
    const server = createServer(app.handler);
    const base = await listen(server);
    const client = new Client({ name: 'longmemory-test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { 'x-api-key': api_key } },
    }));
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const content = Array.isArray(result.content) ? result.content : [];
        const text = content.find((item): item is { type: 'text'; text: string } => item.type === 'text');
        assert.ok(text, `${name} must return text content`);
        return result.isError === true ? { error: text.text } : { body: JSON.parse(text.text) };
    };
    // A REST call that must succeed; T is the part of the reply's data the test reads.
    const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
        const response = await fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-api-key': api_key } });
        const payload = await response.json() as { data: T; error?: unknown };
        assert.ok(response.ok, `${path} returned ${response.status}: ${JSON.stringify(payload.error)}`);
        return payload.data;
    };
    const post = <T>(path: string, body: Record<string, unknown>) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });
    const get = <T>(path: string) => request<T>(path);
    return {
        call,
        post,
        get,
        close: async () => {
            await client.close();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await app.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
};

// The part of a recall reply these tests read.
type recall_body = { items?: Array<{ node: { id: string } }> };

const assert_recalled = (body: recall_body, memory_id: string) => {
    const ids = (body.items ?? []).map((item) => item.node.id);
    assert.ok(ids.includes(memory_id), `recall returned ${JSON.stringify(ids)} without the stored memory ${memory_id}`);
};

test('a memory stored without project_id is found by a recall without project_id', async () => {
    const f = await start();
    try {
        const stored = await f.call('longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        assert.equal(stored.error, undefined);
        const recalled = await f.call('longmemory_recall', { query: 'When does the staging deploy window open?', mode: 'associative', token_budget: 1024 });
        assert.equal(recalled.body.project_missing, undefined, 'recall must read the project that ingest wrote to');
        assert_recalled(recalled.body, stored.body.memory_id);
    } finally {
        await f.close();
    }
});

test('LONGMEMORY_PROJECT_ID pins every MCP call to one project', async () => {
    const f = await start({ mcp_project_id: 'global' });
    try {
        const stored = await f.call('longmemory_ingest', { text: 'Release notes are drafted on Thursdays.', source: 'test' });
        assert.equal(stored.body.project_id, 'global');
        const recalled = await f.call('longmemory_recall', { query: 'When are release notes drafted?', mode: 'associative', token_budget: 1024 });
        assert_recalled(recalled.body, stored.body.memory_id);
        const rest = await f.post<recall_body>('/v1/recall', { text: 'When are release notes drafted?', mode: 'associative', token_budget: 1024 });
        assert_recalled(rest, stored.body.memory_id);
        const elsewhere = await f.call('longmemory_ingest', { text: 'A note for another project.', source: 'test', project_id: 'other' });
        assert.match(elsewhere.error ?? '', /permission denied for project: other/);
    } finally {
        await f.close();
    }
});

test('the server reads LONGMEMORY_PROJECT_ID', () => {
    assert.equal(load_server_config({ LONGMEMORY_PROJECT_ID: ' global ' }).mcp_project_id, 'global');
    assert.equal(load_server_config({}).mcp_project_id, undefined);
});

// POST /v1/recall without a permission context reads the same default project that a projectless
// longmemory_ingest writes to, so the HTTP API finds what agents save.
test('POST /v1/recall without project or permission context finds a memory longmemory_ingest stored without project_id', async () => {
    const f = await start();
    try {
        const stored = await f.call('longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        assert.equal(stored.error, undefined);
        const recalled = await f.post<recall_body>('/v1/recall', { text: 'When does the staging deploy window open?', mode: 'associative', token_budget: 1024 });
        assert_recalled(recalled, stored.body.memory_id);
    } finally {
        await f.close();
    }
});

test('POST /v1/recall without a permission context still finds a memory POST /v1/ingest stored', async () => {
    const f = await start();
    try {
        const stored = await f.post<{ node: { id: string } }>('/v1/ingest', { text: 'The backup job runs nightly at 02:00.' });
        const recalled = await f.post<recall_body>('/v1/recall', { text: 'When does the backup job run?', mode: 'associative', token_budget: 1024 });
        assert_recalled(recalled, stored.node.id);
    } finally {
        await f.close();
    }
});

test('POST /v1/recall with an explicit permission_context reads only the projects it names', async () => {
    const f = await start();
    try {
        const stored = await f.call('longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        const query = { text: 'When does the staging deploy window open?', mode: 'associative', token_budget: 1024 };
        const other = await f.post<recall_body>('/v1/recall', { ...query, permission_context: { project_ids: ['other'] } });
        const ids = (other.items ?? []).map((item) => item.node.id);
        assert.ok(!ids.includes(stored.body.memory_id), 'a permission_context naming another project must not see the default project');
        const named = await f.post<recall_body>('/v1/recall', { ...query, permission_context: { project_ids: [stored.body.project_id] } });
        assert_recalled(named, stored.body.memory_id);
    } finally {
        await f.close();
    }
});

test('GET /v1/timeline without permission parameters lists a memory longmemory_ingest stored without project_id', async () => {
    const f = await start();
    try {
        const stored = await f.call('longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        assert.equal(stored.error, undefined);
        const timeline = await f.get('/v1/timeline?text=staging%20deploy%20window');
        assert.ok(JSON.stringify(timeline).includes(stored.body.memory_id),
            `the timeline must list the memory an agent stored without project_id (${stored.body.memory_id})`);
    } finally {
        await f.close();
    }
});

test('GET /v1/timeline with explicit permission_allow_private=false does not fall back to the default project', async () => {
    const f = await start();
    try {
        const stored = await f.call('longmemory_ingest', { text: 'The rollout freeze starts every Friday at 17:00.', source: 'test' });
        assert.equal(stored.error, undefined);
        const timeline = await f.get('/v1/timeline?text=rollout%20freeze&permission_allow_private=false');
        assert.ok(!JSON.stringify(timeline).includes(stored.body.memory_id),
            `an explicit false permission context must not read the default project (${stored.body.memory_id})`);
    } finally {
        await f.close();
    }
});
