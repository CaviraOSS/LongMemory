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
 *  file  : src/core/recall/recall_text.test.ts
 *  usage : verifies that associative recall matches singular and plural forms of a word
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemory } from '../create_memory.js';
import type { AssociativeRecallResult } from './associative_recall.js';
import { normalize_recall_token } from './recall_text.js';

test('associative recall finds a plural by its singular and the reverse', async () => {
    const memory = createMemory({ db_path: ':memory:' });
    try {
        const stored = {
            cookie: 'We keep session cookies in Redis',
            movies: 'The home screen suggests one movie per visit',
            family: 'The seating plan groups families together',
            replies: 'Support sends the first reply within a day',
        };
        for (const text of Object.values(stored)) await memory.ingest({ user_id: 'plural-check', text });
        for (const [query, text] of Object.entries(stored)) {
            const { items: [top] } = await memory.recall({ text: query, mode: 'associative' }) as AssociativeRecallResult;
            assert.equal(top.node.content.raw, text, query);
            assert.equal(top.breakdown.lexical, 1, query);
        }
    } finally {
        await memory.close();
    }
});

test('singular and plural forms share a recall stem', () => {
    const pairs = [
        ['cookie', 'cookies'], ['movie', 'movies'], ['calorie', 'calories'], ['family', 'families'], ['reply', 'replies'],
        ['supply', 'supplies'], ['assembly', 'assemblies'], ['anomaly', 'anomalies'], ['query', 'queries'], ['policy', 'policies'],
        ['tie', 'ties'], ['die', 'dies'], ['lie', 'lies'], ['fly', 'flies'], ['class', 'classes'], ['process', 'processes'], ['cache', 'caches'],
    ];
    for (const [singular, plural] of pairs) assert.equal(normalize_recall_token(plural), normalize_recall_token(singular), plural);
});

test('different words keep different recall stems', () => {
    const pairs = [
        ['app', 'applies'], ['app', 'apply'], ['movies', 'move'], ['cookies', 'cook'], ['marie', 'mary'], ['julie', 'july'], ['does', 'doe'],
        ['series', 'serial'], ['species', 'special'], ['bus', 'business'], ['status', 'state'], ['analysis', 'analyst'],
    ];
    for (const [left, right] of pairs) assert.notEqual(normalize_recall_token(left), normalize_recall_token(right), `${left} / ${right}`);
    assert.equal(normalize_recall_token('quickly'), 'quick');
    assert.equal(normalize_recall_token('deeply'), 'deep');
});
