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
*  file  : src/core/memory/consolidation_permission.test.ts
*  usage : verifies consolidated memories inherit the strictest source permission
*/

import assert from 'node:assert/strict';
import test from 'node:test';
import type { SourcePermission } from '../types/contract.js';
import { combine_source_permissions } from './consolidation.js';

const permission = (overrides: Partial<SourcePermission>): SourcePermission => ({
    scope: 'public', user_ids: [], team_ids: [], project_ids: [], source_id: null, ...overrides,
});

test('public sources keep a consolidated memory public', () => {
    assert.equal(combine_source_permissions([null, null]), null);
    assert.equal(combine_source_permissions([permission({ scope: 'public' }), null]), null);
});

test('a restricted source keeps its restriction on the consolidated memory', () => {
    assert.deepEqual(combine_source_permissions([permission({ scope: 'user_only', user_ids: ['u1'] }), null]), {
        scope: 'user_only', user_ids: ['u1'], team_ids: [], project_ids: [], source_id: null,
    });
    assert.deepEqual(combine_source_permissions([
        permission({ scope: 'team', team_ids: ['t1', 't2'] }),
        permission({ scope: 'team', team_ids: ['t1'] }),
    ]), { scope: 'team', user_ids: [], team_ids: ['t1'], project_ids: [], source_id: null });
    assert.deepEqual(combine_source_permissions([
        permission({ scope: 'project', project_ids: ['p1'] }),
        permission({ scope: 'project', project_ids: ['p1'] }),
    ]), { scope: 'project', user_ids: [], team_ids: [], project_ids: ['p1'], source_id: null });
});

test('a consolidation that spans privacy scopes is readable by nobody', () => {
    const mixed = combine_source_permissions([
        permission({ scope: 'user_only', user_ids: ['u1'] }),
        permission({ scope: 'team', team_ids: ['t1'] }),
    ]);
    assert.equal(mixed?.scope, 'user_only');
    assert.deepEqual(mixed?.user_ids, [], 'a single scope cannot express both restrictions, so deny everyone');
    assert.deepEqual(combine_source_permissions([
        permission({ scope: 'source_restricted', source_id: 's1' }),
        permission({ scope: 'source_restricted', source_id: 's2' }),
    ]), { scope: 'source_restricted', user_ids: [], team_ids: [], project_ids: [], source_id: null });
});
