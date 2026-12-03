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
*  file  : src/core/recall/fusion.test.ts
*  usage : checks that diversity selection stays bounded by its head
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { select_diverse_head } from './fusion.js';

// Items 2k and 2k+1 are near duplicates; everything else is unrelated.
const twins = (left: number, right: number) => (Math.floor(left / 2) === Math.floor(right / 2) ? 0.95 : 0);

test('select_diverse_head spreads near duplicates apart within the head', () => {
    const items = Array.from({ length: 10 }, (_, index) => index);
    assert.deepEqual(select_diverse_head(items, 10, { lambda: 0.5, similarity: twins }), [0, 2, 4, 6, 8, 1, 3, 5, 7, 9]);
});

test('select_diverse_head keeps items past the head in ranking order and bounds the work', () => {
    const items = Array.from({ length: 5_000 }, (_, index) => index);
    let comparisons = 0;
    const result = select_diverse_head(items, 50, { lambda: 0.5, similarity: (left, right) => { comparisons += 1; return twins(left, right); } });
    assert.deepEqual(result.slice(50), items.slice(50), 'items past the head must keep their ranking order');
    assert.deepEqual([...result.slice(0, 50)].sort((left, right) => left - right), items.slice(0, 50), 'the head must be a reordering of the top 50');
    assert.ok(comparisons <= 50 * 50, `diversity made ${comparisons} comparisons; a head of 50 allows at most 2,500`);
});
