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
*  file  : src/core/entity_context_privacy.test.ts
*  usage : verifies entity records never persist or return a memory's plaintext tokens
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse_perception } from './engine/perception_parser.js';
import { redact_entity_context, type Entity } from './types/entity.js';
import { createMemory } from './create_memory.js';

const event = (text: string) => ({ user_id: 'alice', text });

test('perception stores a digest of context tokens, never the words themselves', () => {
    const parsed = parse_perception({ ...event('Berlin hosts the confidential launch plan for Project Atlas.'), observed_at: 1_700_000_000_000 });
    const context = parsed.entities[0]?.context ?? [];
    assert.ok(context.length > 0);
    for (const token of context) {
        assert.match(token, /^[0-9a-f]{16}$/);
        assert.doesNotMatch(token, /berlin|confidential|launch|atlas/i);
    }
});

test('a resolved entity is returned without the text of the memory that mentioned it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-entity-privacy-'));
    const at = 1_700_000_000_000;
    const memory = createMemory({ store: 'sqlite', db_path: join(directory, 'memory.db') });
    try {
        const ingested = await memory.ingest({ ...event('Berlin hosts the confidential launch plan for Project Atlas.'), at, observed_at: at }) as { diff: { resolved_entities: Array<{ id: string }> } };
        const entity = await memory.getEntity(ingested.diff.resolved_entities[0].id);
        assert.ok(entity, 'the mention must resolve to an entity');
        assert.equal(entity.metadata.context, undefined, 'the stored context must not be returned');
        assert.doesNotMatch(JSON.stringify(entity), /confidential|launch|atlas/i);
    } finally {
        await memory.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test('legacy entity records are redacted on the way out', () => {
    const legacy: Entity = {
        id: 'entity:legacy', canonical_name: 'Berlin', aliases: [], type: 'place', created_at: 1, updated_at: 2,
        world_ids: [], vector: null, confidence: 0.5, metadata: { context: ['confidential', 'launch', 'plan'] },
        drift_history: [{ at: 1, from_context: 'confidential,launch', to_context: 'plan', note: 'shift', drift_score: 0.5, shift_edge_id: null }],
    };
    const redacted = redact_entity_context(legacy);
    assert.equal(redacted.metadata.context, undefined);
    assert.deepEqual(redacted.metadata, {});
    assert.doesNotMatch(JSON.stringify(redacted), /confidential|launch/);
});
