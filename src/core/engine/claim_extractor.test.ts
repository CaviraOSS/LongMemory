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
*  file  : src/core/engine/claim_extractor.test.ts
*  usage : tests where the LongMemory claim extractor ends one statement and starts the next
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import { extract_claims } from './claim_extractor.js';

const claims = (text: string) => extract_claims(text).map((claim) => [claim.subject, claim.predicate, claim.object]);

test('claims keep file names, domains and URLs whole', () => {
    assert.deepEqual(claims('I prefer Node.js over Deno'), [['user', 'prefers', 'node.js over deno']]);
    assert.deepEqual(claims('The project config is in config.yaml'), [['the project config', 'located_in', 'config.yaml']]);
    assert.deepEqual(claims('The API key is in .env'), [['the api key', 'located_in', '.env']]);
    assert.deepEqual(claims('The staging server is at staging.acme.io.'), [['the staging server', 'located_in', 'staging.acme.io']]);
    assert.deepEqual(claims('The dashboard is at https://acme.io/App.View?tab=1&x=!a. I like it'), [
        ['the dashboard', 'located_in', 'https://acme.io/app.view?tab=1&x=!a'],
        ['user', 'prefers', 'it'],
    ]);
    assert.deepEqual(claims('The backend is ASP.NET 9.0'), [['the backend', 'is', 'asp.net 9.0']]);
});

test('claims still end at sentence punctuation', () => {
    const expected = [['user', 'prefers', 'vue.js'], ['the build', 'is', 'slow'], ['alice', 'located_in', 'paris']];
    assert.deepEqual(claims('I prefer Vue.js. The build is slow! Alice is in Paris.'), expected);
    assert.deepEqual(claims('I prefer Vue.js.The build is slow...Alice is in Paris'), expected);
    assert.deepEqual(claims('Is the build slow?yes!no...maybe').length, 4);
});
