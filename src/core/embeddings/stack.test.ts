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
*  file  : src/core/embeddings/stack.test.ts
*  usage : checks which providers the embedding stack falls back to
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { load_embedding_environment } from './environment.js';
import { create_embedding_stack } from './stack.js';

const ollama_env = (fallback?: string) => ({
    LONGMEMORY_EMBEDDING_PROVIDER: 'ollama',
    LONGMEMORY_EMBEDDING_DIMENSION: '8',
    LONGMEMORY_EMBEDDING_MAX_RETRIES: '0',
    ...(fallback === undefined ? {} : { LONGMEMORY_EMBEDDING_FALLBACK: fallback }),
});

// Ollama is down: every request fails the way an unreachable host does.
const unreachable: typeof fetch = async () => { throw new TypeError('fetch failed: connect ECONNREFUSED'); };

const stack_for = (fallback?: string, logger?: (message: string) => void) =>
    create_embedding_stack(load_embedding_environment(ollama_env(fallback))!, { fetch: unreachable, sleep: async () => {}, logger });

test('the stack tries only the configured providers', () => {
    assert.equal(stack_for().name, 'ollama -> synthetic', 'unset keeps the synthetic default');
    assert.equal(stack_for('ollama').name, 'ollama', 'a fallback list without synthetic must not gain it');
    assert.equal(stack_for('none').name, 'ollama');
});

test('an empty entry in the fallback list names no provider', () => {
    assert.equal(stack_for('ollama,').name, 'ollama', 'a trailing comma must not add the synthetic fallback');
    assert.equal(stack_for(' none ').name, 'ollama', 'none with surrounding spaces still disables the fallback');
    assert.equal(stack_for('').name, 'ollama', 'an explicit empty value disables the fallback');
    assert.equal(stack_for('   ').name, 'ollama', 'whitespace-only value also disables the fallback');
});

test('an explicit undefined primary fallback key still reads the legacy fallback key', () => {
    const config = load_embedding_environment({
        LONGMEMORY_EMBEDDING_PROVIDER: 'ollama',
        LONGMEMORY_EMBEDDING_FALLBACK: undefined,
        OM_EMBEDDING_FALLBACK: 'none',
    });
    assert.deepEqual(config?.fallback, []);
    const unset = load_embedding_environment({
        LONGMEMORY_EMBEDDING_PROVIDER: 'ollama',
        LONGMEMORY_EMBEDDING_FALLBACK: undefined,
    });
    assert.deepEqual(unset?.fallback, ['synthetic']);
});

test('with fallback none or empty a provider outage fails the call instead of returning a synthetic vector', async () => {
    await assert.rejects(stack_for('none').embed('deploy window'), /all embedding providers failed: ollama/);
    await assert.rejects(stack_for('').embed('deploy window'), /all embedding providers failed: ollama/);
});

test('a listed synthetic fallback still answers during an outage and says so', async () => {
    const messages: string[] = [];
    const vector = await stack_for('synthetic', (message) => messages.push(message)).embed('deploy window');
    assert.equal(vector.length, 8);
    assert.match(messages.join('\n'), /embedding fallback selected synthetic/);
});

test('SQLite embedding cache survives reopening and separates model and purpose', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createMemory } = await import('../create_memory.js');
    const dir = mkdtempSync(join(tmpdir(), 'lm-embedding-cache-'));
    const db_path = join(dir, 'memory.db');
    let requests = 0;
    const fetcher: typeof fetch = async () => { requests++; return Response.json({ embeddings: [[1, 2, 3, 4, 5, 6, 7, 8]] }); };
    const config = load_embedding_environment(ollama_env('none'))!;
    const make = (model: string) => createMemory({ store: 'sqlite', db_path, embedding_dimension: 8, embedding_provider: create_embedding_stack({ ...config, ollama_model: model }, { fetch: fetcher }) });
    try {
        let memory = make('first');
        await memory.embedImportContent('café');
        await memory.embedImportContent('cafe\u0301');
        assert.equal(requests, 1);
        await memory.close();
        memory = make('first');
        await memory.embedImportContent('café');
        assert.equal(requests, 1);
        await memory.recall({ text: 'café', mode: 'strict' });
        assert.equal(requests, 2);
        await memory.close();
        memory = make('second');
        await memory.embedImportContent('café');
        assert.equal(requests, 3);
        await memory.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('batch cache deduplicates inputs and retains separate provider results', async () => {
    const { fallback_embedding_provider } = await import('./stack.js');
    const values = new Map<string, number[]>();
    const cache = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: number[]) => { values.set(key, value); } };
    let calls = 0;
    let batches = 0;
    const provider = { name: 'test', dimension: 2, embed: async () => [1, 0], embed_many: async (texts: string[]) => { batches++; calls += texts.length; return texts.map(() => [1, 0]); } };
    const stack = new fallback_embedding_provider([provider]);
    assert.equal((await stack.embed_many(['alpha', 'alpha', 'beta'], { cache })).length, 3);
    assert.equal(calls, 2);
    await stack.embed_many(['beta', 'alpha'], { cache });
    assert.equal(calls, 2);
    assert.equal(batches, 1);
});

test('memory retries the primary after caching a fallback result', async () => {
    const { createMemory } = await import('../create_memory.js');
    const { fallback_embedding_provider } = await import('./stack.js');
    let online = false;
    const primary = { name: 'primary', dimension: 2, embed: async () => { if (!online) throw new Error('offline'); return [1, 0]; } };
    const fallback = { name: 'fallback', dimension: 2, embed: async () => [0, 1] };
    const memory = createMemory({ embedding_dimension: 2, embedding_provider: new fallback_embedding_provider([primary, fallback]) });
    try {
        assert.deepEqual(await memory.embedImportContent('recovery'), [0, 1]);
        online = true;
        assert.deepEqual(await memory.embedImportContent('recovery'), [1, 0]);
    } finally { await memory.close(); }
});

test('cached fallback does not prevent retrying a recovered primary provider', async () => {
    const { fallback_embedding_provider } = await import('./stack.js');
    const values = new Map<string, number[]>();
    const cache = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: number[]) => { values.set(key, value); } };
    let online = false;
    const primary = { name: 'primary', dimension: 2, embed: async () => { if (!online) throw new Error('offline'); return [1, 0]; } };
    const fallback = { name: 'fallback', dimension: 2, embed: async () => [0, 1] };
    const stack = new fallback_embedding_provider([primary, fallback]);
    assert.deepEqual(await stack.embed('test', { cache }), [0, 1]);
    online = true;
    assert.deepEqual(await stack.embed('test', { cache }), [1, 0]);
});

test('stats report actual in-memory and persistent embedding cache hits', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createMemory } = await import('../create_memory.js');
    const dir = mkdtempSync(join(tmpdir(), 'lm-cache-stats-'));
    const config = load_embedding_environment(ollama_env('none'))!;
    let calls = 0;
    const fetcher: typeof fetch = async () => { calls++; return Response.json({ embeddings: [[1,2,3,4,5,6,7,8]] }); };
    const create = () => createMemory({ store: 'sqlite', db_path: join(dir, 'db'), embedding_dimension: 8, embedding_provider: create_embedding_stack(config, { fetch: fetcher }) });
    try {
        let memory = create();
        await memory.embedImportContent('release artifact');
        await memory.embedImportContent('release artifact');
        assert.equal((await memory.getStats()).efficiency.embedding_cache.memory_hits, 1);
        await memory.close();
        memory = create();
        await memory.embedImportContent('release artifact');
        const stats = (await memory.getStats()).efficiency.embedding_cache;
        assert.equal(stats.persistent_hits, 1);
        assert.equal(stats.hit_rate, 0);
        assert.equal(stats.persistent_hit_rate, 1);
        assert.ok(stats.hit_rate !== null && stats.hit_rate >= 0 && stats.hit_rate <= 1);
        assert.ok(stats.persistent_hit_rate !== null && stats.persistent_hit_rate >= 0 && stats.persistent_hit_rate <= 1);
        assert.equal(calls, 1);
        await memory.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('persistent embedding cache evicts old entries per space and remains readable in readonly mode', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createMemory } = await import('../create_memory.js');
    const Database = (await import('better-sqlite3')).default;
    const dir = mkdtempSync(join(tmpdir(), 'lm-cache-bound-'));
    const db_path = join(dir, 'db');
    const config = load_embedding_environment(ollama_env('none'))!;
    let requests = 0;
    const fetcher: typeof fetch = async () => { requests++; return Response.json({ embeddings: [[1,2,3,4,5,6,7,8]] }); };
    const make = (user_id: string, readonly = false) => createMemory({ store: 'sqlite', db_path, user_id, readonly, embedding_cache_size: 2, embedding_dimension: 8, embedding_provider: create_embedding_stack(config, { fetch: fetcher }) });
    try {
        let memory = make('alice');
        for (const text of ['alpha', 'beta', 'gamma']) await memory.recall({ text, mode: 'strict' });
        await memory.close();
        const other = make('bob');
        await other.embedImportContent('alice unrelated');
        await other.close();
        const db = new Database(db_path, { readonly: true });
        try { assert.deepEqual(db.prepare('SELECT user_id, count(*) AS count FROM embedding_cache GROUP BY user_id ORDER BY user_id').all(), [{ user_id: 'alice', count: 2 }, { user_id: 'bob', count: 1 }]); } finally { db.close(); }
        memory = make('alice', true);
        await memory.recall({ text: 'beta', mode: 'strict' });
        assert.equal(requests, 4);
        await memory.recall({ text: 'alpha', mode: 'strict' });
        assert.equal(requests, 5);
        await memory.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the assetfeed provider batches at 64 inputs, sets input_type and restores order', async () => {
    const calls: any[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push(body);
        const data = body.input.map((_: string, index: number) => ({ index, embedding: [index + 1, 0, 0, 0] })).reverse();
        return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const config = load_embedding_environment({ LONGMEMORY_EMBEDDING_PROVIDER: 'assetfeed', ASSETFEED_API_KEY: 'k', LONGMEMORY_EMBEDDING_DIMENSION: '4', LONGMEMORY_EMBEDDING_FALLBACK: 'none' })!;
    const stack = create_embedding_stack(config, { fetch: fetcher, sleep: async () => {} });
    const vectors = await stack.embed_many!(Array.from({ length: 65 }, (_, i) => `t${i}`), { purpose: 'query' });
    assert.equal(vectors.length, 65);
    assert.deepEqual(calls.map((call) => call.input.length), [64, 1]);
    assert.equal(calls[0].input_type, 'query');
    assert.equal(calls[0].dimensions, 256);
    assert.ok(vectors[1][0] > 0 && vectors[1][1] === 0, 'second input keeps its own vector');
});

const aiapi_network_env = { LONGMEMORY_EMBEDDING_PROVIDER: 'aiapi-network', AI_API_KEY: 'k', LONGMEMORY_EMBEDDING_DIMENSION: '4', LONGMEMORY_EMBEDDING_FALLBACK: 'none' };

test('the aiapi-network provider sends one batch with the configured dimension and restores order', async () => {
    const calls: Array<{ url: string; authorization: string | null; body: any }> = [];
    const fetcher: typeof fetch = async (url, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization'), body });
        const data = body.input.map((_: string, index: number) => ({ index, embedding: index === 0 ? [1, 0, 0, 0] : [0, 1, 0, 0] })).reverse();
        return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const stack = create_embedding_stack(load_embedding_environment(aiapi_network_env)!, { fetch: fetcher, sleep: async () => {} });
    assert.deepEqual(await stack.embed_many!(['first', 'second']), [[1, 0, 0, 0], [0, 1, 0, 0]]);
    assert.deepEqual(calls, [{
        url: 'https://api.aiapi.network/v1/embeddings',
        authorization: 'Bearer k',
        body: { model: 'text-embedding-3-small', input: ['first', 'second'], dimensions: 4, encoding_format: 'float' },
    }]);
});

test('the aiapi-network provider needs AI_API_KEY and is never chosen because the key is set', async () => {
    assert.equal(load_embedding_environment({ AI_API_KEY: 'k' }), null);
    const stack = create_embedding_stack(load_embedding_environment({ ...aiapi_network_env, AI_API_KEY: '' })!, { fetch: unreachable, sleep: async () => {} });
    await assert.rejects(stack.embed('text'), /AI API embeddings require AI_API_KEY/);
});
