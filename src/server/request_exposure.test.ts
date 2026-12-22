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
*  file  : src/server/request_exposure.test.ts
*  usage : verifies exposed binds require a key and host/origin headers are trusted only locally
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as http_request, createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create_long_memory_app } from './app.js';
import { is_loopback_host, load_server_config, require_api_key_for_exposed_binds, type server_config } from './config.js';
import { merge_serve_config } from '../cli/commands/serve.js';

const api_key = 'test-key';

const config_for = (db_path: string, overrides: Partial<server_config> = {}): server_config => ({
    host: '127.0.0.1',
    port: 0,
    api_key,
    control_db_path: null,
    mcp_http: false,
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

const get = (base: string, path: string, headers: Record<string, string>): Promise<{ status: number; body: any }> => new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const request = http_request({ hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: 'GET', headers: { 'x-api-key': api_key, ...headers } }, (response) => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { raw += chunk; });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: raw ? JSON.parse(raw) : null }));
    });
    request.on('error', reject);
    request.end();
});

test('only real loopback addresses count as loopback binds', () => {
    for (const host of ['127.0.0.1', '127.8.9.10', 'localhost', 'LOCALHOST', '::1', '[::1]', '0:0:0:0:0:0:0:1']) {
        assert.equal(is_loopback_host(host), true, `${host} must be loopback`);
    }
    for (const host of ['::', '[::]', '0.0.0.0', '192.168.1.5', '10.0.0.1', 'example.com', '']) {
        assert.equal(is_loopback_host(host), false, `${host} must require a key`);
    }
});

test('an exposed bind or MCP HTTP without an API key is rejected', () => {
    assert.throws(() => require_api_key_for_exposed_binds(config_for(':memory:', { host: '::', api_key: null })), /LONGMEMORY_API_KEY is required/);
    assert.throws(() => require_api_key_for_exposed_binds(config_for(':memory:', { host: '0.0.0.0', api_key: null })), /LONGMEMORY_API_KEY is required/);
    assert.throws(() => require_api_key_for_exposed_binds(config_for(':memory:', { mcp_http: true, api_key: null })), /LONGMEMORY_API_KEY is required/);
    assert.doesNotThrow(() => require_api_key_for_exposed_binds(config_for(':memory:', { api_key: null })));
    assert.doesNotThrow(() => require_api_key_for_exposed_binds(config_for(':memory:', { host: '::', api_key })));
});

test('the serve command re-checks exposure after CLI overrides', () => {
    const base = load_server_config({ LONGMEMORY_DB_PATH: ':memory:' });
    assert.doesNotThrow(() => merge_serve_config(base, {}));
    assert.throws(() => merge_serve_config(base, { host: '0.0.0.0' }), /LONGMEMORY_API_KEY is required/);
    assert.throws(() => merge_serve_config(base, { host: '::' }), /LONGMEMORY_API_KEY is required/);
    assert.throws(() => merge_serve_config(base, { mcp_http: true }), /LONGMEMORY_API_KEY is required/);
    assert.doesNotThrow(() => merge_serve_config({ ...base, api_key }, { host: '0.0.0.0', mcp_http: true }));
});

test('a forged Host header is refused on a loopback bind', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-host-'));
    const app = create_long_memory_app({ config: config_for(join(directory, 'memory.db')) });
    const server = createServer(app.handler);
    const base = await listen(server);
    try {
        const forged = await get(base, '/v1/whoami', { host: 'attacker.example' });
        assert.equal(forged.status, 403);
        assert.equal(forged.body?.error?.code, 'invalid_host');
        const allowed = await get(base, '/v1/whoami', { host: `127.0.0.1:${(server.address() as AddressInfo).port}` });
        assert.equal(allowed.status, 200);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await app.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test('a cross-site Origin is refused unless it is configured', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-origin-'));
    const app = create_long_memory_app({ config: config_for(join(directory, 'memory.db'), { allowed_origins: ['http://localhost:3000'] }) });
    const server = createServer(app.handler);
    const base = await listen(server);
    try {
        const forged = await get(base, '/v1/whoami', { origin: 'http://attacker.example' });
        assert.equal(forged.status, 403);
        assert.equal(forged.body?.error?.code, 'invalid_origin');
        const allowed = await get(base, '/v1/whoami', { origin: 'http://localhost:3000' });
        assert.equal(allowed.status, 200);
        const same_origin = await get(base, '/v1/whoami', { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
        assert.equal(same_origin.status, 200);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await app.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
