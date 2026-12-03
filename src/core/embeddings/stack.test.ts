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
