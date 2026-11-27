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
import type { server_config } from './config.js';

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
    return {
        call,
        close: async () => {
            await client.close();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await app.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
};

const recalled_ids = (body: { items?: Array<{ node: { id: string } }> }) => (body.items ?? []).map((item) => item.node.id);

test('a memory stored without project_id is found by a recall without project_id', async () => {
    const f = await start();
    try {
        const stored = await f.call('longmemory_ingest', { text: 'The staging deploy window opens every Tuesday at 09:00.', source: 'test' });
        assert.equal(stored.error, undefined);
        const recalled = await f.call('longmemory_recall', { query: 'When does the staging deploy window open?', mode: 'associative', token_budget: 1024 });
        assert.equal(recalled.body.project_missing, undefined, 'recall must read the project that ingest wrote to');
        assert.ok(
            recalled_ids(recalled.body).includes(stored.body.memory_id),
            `recall returned ${JSON.stringify(recalled_ids(recalled.body))} without the stored memory ${stored.body.memory_id}`,
        );
    } finally {
        await f.close();
    }
});
