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
 *  file  : src/server/path_params.test.ts
 *  usage : verifies that a malformed path parameter is a client error
 */

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { create_long_memory_app } from './app.js';
import type { server_config } from './config.js';

const config: server_config = {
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
};

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

test('a path parameter whose percent escape does not decode is a 400, not a 500', async () => {
    const app = create_long_memory_app({ config });
    const server = createServer(app.handler);
    const base = await listen(server);
    try {
        for (const path of ['/v1/explain/%E0%A4%A', '/v1/worlds/%', '/v1/entities/abc%zz']) {
            const response = await fetch(`${base}${path}`);
            const body = await response.json() as { error: { code: string } };
            assert.equal(response.status, 400, path);
            assert.equal(body.error.code, 'validation_error', path);
        }
        const encoded = await fetch(`${base}/v1/explain/${encodeURIComponent('missing node')}`);
        assert.notEqual(encoded.status, 400, 'a well-formed id still reaches its handler');
        assert.notEqual(encoded.status, 500);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await app.close();
    }
});
