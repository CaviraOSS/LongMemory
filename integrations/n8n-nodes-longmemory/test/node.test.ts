/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : integrations/n8n-nodes-longmemory/test/node.test.ts
 *  usage : exercises the LongMemory n8n node and credential definitions
 */

/* eslint-disable @n8n/community-nodes/no-restricted-imports */
import assert from 'node:assert/strict';
import test from 'node:test';
import { LongMemoryApi } from '../credentials/LongMemoryApi.credentials.js';
import { LongMemory } from '../nodes/LongMemory/LongMemory.node.js';

type capture = {
    request: { method?: string; url: string; body?: unknown; json?: boolean };
    credential: string;
};

const context = (options: {
    parameters?: Record<string, unknown>;
    input?: Array<{ json: Record<string, unknown> }>;
    response?: unknown;
    credentials?: Record<string, unknown>;
    workflow_id?: string;
    continue_on_fail?: boolean;
    error?: Error;
} = {}) => {
    const calls: capture[] = [];
    const input = options.input ?? [{ json: { seed: 1 } }];
    const ctx = {
        getInputData: () => input,
        getCredentials: async () => ({ baseUrl: 'http://127.0.0.1:7331/', ...options.credentials }),
        getNodeParameter: (name: string) => {
            const defaults: Record<string, unknown> = {
                operation: 'stats', query: 'ship date', mode: 'associative', limit: 25,
                tokenBudget: 2048, text: 'remember this', userId: 'n8n-user', source: 'workflow',
                memoryId: 'memory/id with space',
            };
            return (options.parameters ?? defaults)[name] ?? defaults[name];
        },
        getWorkflow: () => ({ id: options.workflow_id ?? 'wf-1' }),
        helpers: {
            httpRequestWithAuthentication: async function (_credential: string, request: capture['request']) {
                calls.push({ request, credential: _credential });
                if (options.error) throw options.error;
                return options.response ?? { data: { ok: true } };
            },
        },
        continueOnFail: () => options.continue_on_fail ?? false,
        getNode: () => ({ name: 'LongMemory', type: 'longMemory', typeVersion: 1, parameters: {}, position: [0, 0] }),
    };
    return { ctx, calls, input };
};

test('node description exposes recall, store, explain and stats operations', () => {
    const node = new LongMemory();
    assert.equal(node.description.name, 'longMemory');
    assert.equal(node.description.credentials?.[0]?.name, 'longMemoryApi');
    const operation = node.description.properties.find((property) => property.name === 'operation');
    assert.deepEqual(operation?.options?.map((option) => ('value' in option ? option.value : null)), ['recall', 'store', 'explain', 'stats']);
    assert.equal(operation?.default, 'recall');
});

test('recall maps query, mode, limit and token budget to /v1/recall', async () => {
    const node = new LongMemory();
    const { ctx, calls } = context({ parameters: { operation: 'recall', query: 'When?', mode: 'strict', limit: 10, tokenBudget: 512 } });
    const result = await node.execute.call(ctx as never);
    assert.deepEqual(result, [[{ json: { ok: true }, pairedItem: 0 }]]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.credential, 'longMemoryApi');
    assert.deepEqual(calls[0]?.request, {
        method: 'POST',
        url: 'http://127.0.0.1:7331/v1/recall',
        body: { text: 'When?', mode: 'strict', k: 10, token_budget: 512 },
        json: true,
    });
});

test('store maps ingest fields, source metadata and workflow id', async () => {
    const node = new LongMemory();
    const { ctx, calls } = context({ parameters: { operation: 'store', userId: 'alice', text: 'Durable fact', source: 'n8n-prod' }, workflow_id: 'wf-42' });
    const result = await node.execute.call(ctx as never);
    assert.deepEqual(result, [[{ json: { ok: true }, pairedItem: 0 }]]);
    assert.deepEqual(calls[0]?.request, {
        method: 'POST',
        url: 'http://127.0.0.1:7331/v1/ingest',
        body: {
            user_id: 'alice',
            text: 'Durable fact',
            source: { id: 'n8n-prod', type: 'n8n' },
            metadata: { source_type: 'n8n', workflow_id: 'wf-42' },
        },
        json: true,
    });
});

test('explain encodes the memory id and stats hits /v1/stats', async () => {
    const node = new LongMemory();
    const explain = context({ parameters: { operation: 'explain', memoryId: 'memory/id with space' } });
    await node.execute.call(explain.ctx as never);
    assert.equal(explain.calls[0]?.request.method, 'GET');
    assert.equal(explain.calls[0]?.request.url, 'http://127.0.0.1:7331/v1/explain/memory%2Fid%20with%20space');

    const stats = context({ parameters: { operation: 'stats' }, response: { nodes: 3 } });
    const result = await node.execute.call(stats.ctx as never);
    assert.equal(stats.calls[0]?.request.method, 'GET');
    assert.equal(stats.calls[0]?.request.url, 'http://127.0.0.1:7331/v1/stats');
    assert.deepEqual(result, [[{ json: { nodes: 3 }, pairedItem: 0 }]]);
});

test('multiple input items preserve pairedItem and continueOnFail keeps failed items', async () => {
    const node = new LongMemory();
    const { ctx, calls } = context({
        input: [{ json: { seed: 1 } }, { json: { seed: 2 } }],
        error: new Error('upstream failed'),
        continue_on_fail: true,
    });
    const result = await node.execute.call(ctx as never);
    assert.equal(calls.length, 2);
    assert.equal(result[0]?.length, 2);
    assert.deepEqual(result[0]?.[0]?.pairedItem, 0);
    assert.deepEqual(result[0]?.[1]?.pairedItem, 1);
    assert.equal(result[0]?.[0]?.json?.seed, 1);
    assert.ok(result[0]?.[0]?.error instanceof Error);
});

test('failures throw when continueOnFail is disabled', async () => {
    const node = new LongMemory();
    const { ctx } = context({ error: new Error('upstream failed'), continue_on_fail: false });
    await assert.rejects(() => node.execute.call(ctx as never), /upstream failed/);
});

test('credential definition authenticates with a bearer key and tests /health', () => {
    const credential = new LongMemoryApi();
    assert.equal(credential.name, 'longMemoryApi');
    assert.equal(credential.authenticate.type, 'generic');
    assert.deepEqual(credential.authenticate.properties.headers, {
        Authorization: '=Bearer {{$credentials.apiKey}}',
    });
    assert.deepEqual(credential.test.request, {
        baseURL: '={{$credentials.baseUrl}}',
        url: '/health',
    });
});
