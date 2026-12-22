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
 *  file  : src/server/mcp_sync_reports.test.ts
 *  usage : verifies that repeated MCP connector syncs do not grow the project state a server keeps
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { create_connector_registry } from '../connectors/registry.js';
import { control_db } from '../control/control_db.js';
import { public_permission } from '../core/connectors/permission.js';
import type { SourceDocument } from '../core/connectors/source_document.js';
import { project_state } from '../core/project/project_state.js';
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

// Three documents, so every sync of the connector maps three import plans.
const release_documents: SourceDocument[] = [1, 2, 3].map((index) => ({
    id: `release-note-${index}`, source_type: 'document', external_id: `release-note-${index}`, url: null, title: `Release note ${index}`, author: null,
    created_at: 1_790_000_000_000, updated_at: 1_790_000_000_000, fetched_at: 1_790_000_000_000,
    content: `# Release note ${index}\n\nThe release ships feature ${index}.\n`, metadata: {}, permissions: public_permission(), version: '1', checksum: `release-note-${index}-v1`,
}));

// The docs connector, connected to the three documents whatever configuration the sync passes.
// Each test gets its own registry so the test connector never leaks into other tests or servers.
const create_release_registry = () => {
    const registry = create_connector_registry();
    registry.register('test_release_docs', () => {
        const connector = registry.load('docs');
        const connect = connector.connect.bind(connector);
        connector.connect = () => connect({ documents: release_documents });
        return connector;
    });
    return registry;
};

type sync_reply = { connector_id: string; dry_run: boolean; plans: unknown[]; started_at: number };

// Syncs the connector into one project through MCP five times, each call its own HTTP request, and
// checks every project state the server kept. longmemory_sync_connector is a dry run by default, so
// each call maps all three documents again and returns their plans.
const assert_syncs_keep_latest_report = async (t: TestContext, config: server_config, auth: Record<string, string>) => {
    const recorded = t.mock.method(project_state.prototype, 'record');
    const registry = create_release_registry();
    const app = create_long_memory_app({ config, connector_registry: registry });
    const server = createServer(app.handler);
    const base = await listen(server);
    const tool = async (name: string, args: Record<string, unknown>) => {
        const response = await fetch(`${base}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...auth },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        });
        assert.equal(response.status, 200, `${name} returned HTTP ${response.status}`);
        const text = await response.text();
        const line = text.split('\n').find((entry) => entry.startsWith('data: '));
        const reply = JSON.parse(line ? line.slice('data: '.length) : text) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
        const content = reply.result?.content?.[0]?.text ?? '';
        assert.notEqual(reply.result?.isError, true, `${name} failed: ${content}`);
        return JSON.parse(content) as unknown;
    };
    try {
        // A project write first, so every project state the server builds records an event.
        await tool('longmemory_remember_decision', { project_id: 'roadmap', decision: 'Ship monthly.', reason: 'recorded by the test' });
        const replies: sync_reply[] = [];
        for (let sync = 0; sync < 5; sync++) replies.push(await tool('longmemory_sync_connector', { project_id: 'roadmap', connector_id: 'test_release_docs' }) as sync_reply);
        assert.deepEqual(replies.map((reply) => [reply.dry_run, reply.plans.length]), Array.from({ length: 5 }, () => [true, 3]), 'each sync must still return the plans it mapped');

        const states = [...new Set(recorded.mock.calls.map((call) => call.this))].filter((state) => state instanceof project_state);
        const kept = states.flatMap((state) => state.sync_reports);
        assert.ok(kept.length > 0, 'a project state must keep the sync reports');
        for (const state of states) {
            assert.ok(state.sync_reports.length <= 1, `a project state kept ${state.sync_reports.length} reports for one connector`);
        }
        assert.deepEqual(kept.map((report) => report.plans.length), kept.map(() => 0), 'a kept report must not hold the plans its sync mapped');
        assert.ok(kept.some((report) => report.started_at === replies[4].started_at), 'the latest sync report must be kept');
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await app.close();
        registry.unregister('test_release_docs');
    }
};

const in_directory = async (run: (directory: string) => Promise<void>) => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-mcp-sync-reports-'));
    try {
        await run(directory);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
};

test('legacy mode: repeated MCP syncs of a connector keep one report for it, without plans, in project state', (t) => in_directory(async (directory) => {
    await assert_syncs_keep_latest_report(t, legacy_config(directory), { 'x-api-key': api_key });
}));

test('control mode: repeated MCP syncs of a connector keep one report for it, without plans, in project state', (t) => in_directory(async (directory) => {
    const token = seed_alice(join(directory, 'control.db'));
    await assert_syncs_keep_latest_report(t, control_config(directory), { authorization: `Bearer ${token}` });
}));
