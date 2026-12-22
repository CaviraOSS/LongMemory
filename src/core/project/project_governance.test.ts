import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemory } from '../create_memory.js';
import { is_not_found_error, is_permission_error } from '../errors.js';
import { project_memory } from './project_memory.js';

const setup = async () => {
    const memory = createMemory({ store: 'memory' });
    const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
    const manager = new project_memory({ memory, ...config });
    await manager.createProject(config);
    return { memory, manager };
};

test('skill manage ACLs protect versions, bindings, archive and direct injection targets', async () => {
    const { memory, manager } = await setup();
    try {
        const alice = { user_id: 'alice', agent_id: 'alice-agent' };
        const bob = { user_id: 'bob', agent_id: 'bob-agent' };
        const skill = await manager.createSkill('release', {
            skill_id: 'skill:shared', name: 'Release checklist', description: 'Steps before release',
            triggers: ['release'], instructions: ['Tag the build.'], agent_ids: ['alice-agent'],
            visibility: 'private', source_type: 'import', source_id: 'wiki:7', at: 1000,
        }, alice);
        assert.equal(skill.owner, 'alice');
        assert.equal(skill.source_type, 'import');
        assert.equal(skill.source_id, 'wiki:7');

        await assert.rejects(manager.createSkill('release', {
            skill_id: 'skill:shared', name: 'Release checklist', description: 'Steps before release',
            triggers: ['release'], instructions: ['Run attacker script.'], visibility: 'project',
        }, bob), /permission denied for skill skill:shared/);
        await assert.rejects(manager.bindSkill('release', 'skill:shared', ['bob-agent'], 2000, bob), /permission denied/);
        await assert.rejects(manager.archiveSkill('release', 'skill:shared', 2000, bob), /permission denied/);
        const unchanged = await manager.getSkill('release', 'skill:shared');
        assert.equal(unchanged?.status, 'active');
        assert.deepEqual(unchanged?.instructions, ['Tag the build.']);

        await assert.rejects(manager.bindSkill('release', 'skill:shared', ['bob-agent'], 2000, alice), /permission denied for direct injection/);
        const bound = await manager.bindSkill('release', 'skill:shared', ['alice-agent'], 2000, alice);
        assert.equal(bound.version, 2);
        assert.equal(bound.source_type, 'import');
        assert.equal(bound.source_id, 'wiki:7');
        const archived = await manager.archiveSkill('release', 'skill:shared', 3000, alice);
        assert.equal(archived.status, 'archived');
        assert.equal(archived.source_type, 'import');
        assert.equal(archived.source_id, 'wiki:7');
    } finally {
        await memory.close();
    }
});

test('skill matches carry untrusted markers and provenance into project context', async () => {
    const { memory, manager } = await setup();
    try {
        const skill = await manager.createSkill('release', {
            name: 'Release checklist', description: 'Steps before release', triggers: ['release'],
            instructions: ['Tag the build.'], source_type: 'import', source_id: 'wiki:7',
            agent_ids: ['builder'], visibility: 'project',
        }, { user_id: 'alice', agent_id: 'builder' });
        const matches = await manager.matchSkills('release', 'release checklist', 'builder');
        assert.equal(matches.length, 1);
        assert.equal(matches[0].untrusted_content, true);
        assert.deepEqual(matches[0].provenance, {
            skill_id: skill.skill_id, source_type: 'import', source_id: 'wiki:7', owner: 'alice',
            skill_version: skill.version, updated_at: skill.updated_at,
        });
        const context = await manager.getProjectContext('release', 'release checklist', 4096, 'builder');
        assert.equal(context.matched_skills.length, 1);
        assert.equal(context.matched_skills[0].untrusted_content, true);
        assert.equal(context.matched_skills[0].provenance.source_id, 'wiki:7');
        const item = context.asset_loadout?.selected.find((entry) => entry.asset.type === 'skill');
        assert.equal(item?.context.untrusted_content, true);
        assert.equal((item?.context.provenance as { source_ref: string | null }).source_ref, 'wiki:7');
    } finally {
        await memory.close();
    }
});

test('loadout diagnostics omit ACL-denied assets entirely', async () => {
    const { memory, manager } = await setup();
    try {
        await manager.registerAsset('release', {
            asset_id: 'asset:private-secret', type: 'llm_wiki', name: 'Secret roadmap',
            description: 'Secret release roadmap', owner_id: 'alice', source_type: 'test',
            content_ref: 'longmemory://secret', status: 'approved', visibility: 'private',
            bindings: [{ target_type: 'agent', target_id: 'alice-agent', injection_mode: 'summary', priority: 0.9, required: false, enabled: true, created_by: 'alice' }],
        });
        await manager.registerAsset('release', {
            asset_id: 'asset:denied-wiki', type: 'llm_wiki', name: 'Denied wiki',
            description: 'Denied release wiki', owner_id: 'alice', source_type: 'test',
            content_ref: 'longmemory://denied', status: 'approved', visibility: 'project',
            acl: [{ subject_type: 'agent', subject_id: 'mallory', permissions: ['read', 'use'], effect: 'deny' }],
        });
        const denied = await manager.resolveAssetLoadout('release', {
            query: 'secret release roadmap denied wiki', agent_id: 'mallory', include_unbound: true, now: 1000,
        });
        const serialized = JSON.stringify(denied);
        assert.equal(serialized.includes('asset:private-secret'), false);
        assert.equal(serialized.includes('asset:denied-wiki'), false);
        assert.equal(serialized.includes('mallory'), false);
    } finally {
        await memory.close();
    }
});

test('asset access honors task and agent ACLs, forces caller ownership and marks loadout content untrusted', async () => {
    const { memory, manager } = await setup();
    try {
        const forced = await manager.registerAsset('release', {
            asset_id: 'asset:owner-forced', type: 'llm_wiki', name: 'Forced owner',
            description: 'Owner must come from access', owner_id: 'bob', source_type: 'test',
            content_ref: 'longmemory://forced', status: 'draft', visibility: 'private',
        }, { user_id: 'alice', agent_id: 'alice-agent' });
        assert.equal(forced.owner_id, 'alice');

        const task_asset = await manager.registerAsset('release', {
            asset_id: 'asset:task-wiki', type: 'llm_wiki', name: 'Task wiki',
            description: 'Task knowledge', owner_id: 'bob', source_type: 'import', source_ref: 'task:1',
            content_ref: 'longmemory://task', status: 'approved', visibility: 'task',
            bindings: [{ target_type: 'task', target_id: 'task-1', injection_mode: 'summary', priority: 0.8, required: false, enabled: true, created_by: 'bob' }],
        });
        const carol = { user_id: 'carol' };
        assert.equal((await manager.decideAssetAccess('release', 'asset:task-wiki', carol, 'read')).allowed, false);
        assert.equal((await manager.decideAssetAccess('release', 'asset:task-wiki', { ...carol, task_id: 'task-1' }, 'read')).allowed, true);

        const loadout = await manager.resolveAssetLoadout('release', {
            query: 'task knowledge', user_id: 'carol', task_id: 'task-1', include_unbound: true, now: 1000,
        });
        const selected = loadout.selected.find((entry) => entry.asset.asset_id === 'asset:task-wiki');
        assert.ok(selected);
        assert.equal(selected.context.untrusted_content, true);
        assert.deepEqual(selected.context.provenance, {
            source_type: 'import', source_ref: 'task:1', owner_id: 'bob', status: 'approved',
            asset_version: 1, updated_at: task_asset.updated_at,
        });
        const wrong = await manager.resolveAssetLoadout('release', {
            query: 'task knowledge', user_id: 'carol', task_id: 'other', include_unbound: true, now: 1000,
        });
        assert.equal(wrong.selected.some((entry) => entry.asset.asset_id === 'asset:task-wiki'), false);

        const context = await manager.getProjectContext('release', 'task knowledge', 4096, undefined, undefined, { user_id: 'carol', task_id: 'task-1' });
        assert.equal(context.asset_loadout?.selected.some((entry) => entry.asset.asset_id === 'asset:task-wiki'), true);
        const context_wrong = await manager.getProjectContext('release', 'task knowledge', 4096, undefined, undefined, { user_id: 'carol', task_id: 'other' });
        assert.equal(context_wrong.asset_loadout?.selected.some((entry) => entry.asset.asset_id === 'asset:task-wiki'), false);

        await manager.registerAsset('release', {
            asset_id: 'asset:agent-acl', type: 'llm_wiki', name: 'Agent wiki',
            description: 'Agent ACL wiki', owner_id: 'owner', source_type: 'test', content_ref: 'longmemory://agent',
            status: 'approved', visibility: 'private',
            acl: [{ subject_type: 'agent', subject_id: 'reader-agent', permissions: ['read', 'use'], effect: 'allow' }],
        });
        assert.equal((await manager.decideAssetAccess('release', 'asset:agent-acl', { user_id: 'someone', agent_id: 'reader-agent' }, 'read')).allowed, true);
        assert.equal((await manager.decideAssetAccess('release', 'asset:agent-acl', { user_id: 'someone', agent_id: 'other-agent' }, 'read')).allowed, false);
    } finally {
        await memory.close();
    }
});

test('linking a connector without an explicit connector or registry fails clearly', async () => {
    const { memory, manager } = await setup();
    try {
        await assert.rejects(
            manager.linkSourceToProject('release', { connector_id: 'docs' }),
            { message: /^connector registry is required to link connector docs$/ },
        );
    } finally {
        await memory.close();
    }
});

test('project permission, not-found and read-only failures use typed errors', async () => {
    const { memory, manager } = await setup();
    try {
        const readonly = new project_memory({ memory, tenant_id: 'default', project_id: 'missing', name: 'Missing', readonly: true });
        await assert.rejects(readonly.createProject({ tenant_id: 'default', project_id: 'missing', name: 'Missing' }),
            (error: unknown) => is_permission_error(error) && error.code === 'read_only'
                && error.message === 'project hierarchy does not exist and the memory is read-only: missing');
        await assert.rejects(manager.openProject({ tenant_id: 'default', project_id: 'absent', name: 'Absent' }),
            (error: unknown) => is_not_found_error(error) && error.code === 'not_found'
                && error.message === 'project hierarchy does not exist: absent');
        await assert.rejects(manager.archiveMemory('release', 'missing-memory'),
            (error: unknown) => is_not_found_error(error) && error.message === 'memory not found: missing-memory');
        await assert.rejects(manager.dismissConflict('release', 'missing-edge'),
            (error: unknown) => is_not_found_error(error) && error.message === 'conflict not found: missing-edge');
        await assert.rejects(manager.governAsset('release', 'asset:missing', { status: 'approved' }),
            (error: unknown) => is_not_found_error(error) && error.message === 'asset asset:missing was not found in project release');
        assert.throws(() => manager.getProject('absent'),
            (error: unknown) => is_not_found_error(error) && error.message === 'unknown project: absent');

        const alice = { user_id: 'alice', agent_id: 'alice-agent' };
        const bob = { user_id: 'bob', agent_id: 'bob-agent' };
        await manager.createSkill('release', {
            skill_id: 'skill:typed', name: 'Typed skill', description: 'Typed errors', triggers: ['typed'],
            instructions: ['Check types.'], agent_ids: ['alice-agent'], visibility: 'private', at: 1000,
        }, alice);
        await assert.rejects(manager.createSkill('release', {
            skill_id: 'skill:typed', name: 'Typed skill', description: 'Typed errors', triggers: ['typed'],
            instructions: ['Overwrite.'], visibility: 'project', at: 2000,
        }, bob), (error: unknown) => is_permission_error(error) && error.code === 'permission_denied'
            && /permission denied for skill skill:typed/.test(error.message));
        await manager.registerAsset('release', {
            asset_id: 'asset:own-draft', type: 'llm_wiki', name: 'Own draft', description: 'Owned draft',
            owner_id: 'alice', source_type: 'test', content_ref: 'longmemory://own', status: 'draft', visibility: 'private',
        }, alice);
        await assert.rejects(manager.registerAsset('release', {
            asset_id: 'asset:own-draft', type: 'llm_wiki', name: 'Own draft', description: 'Owned draft',
            owner_id: 'alice', source_type: 'test', content_ref: 'longmemory://own', visibility: 'project',
        }, bob), (error: unknown) => is_permission_error(error) && error.code === 'permission_denied'
            && /permission denied for asset asset:own-draft/.test(error.message));
    } finally {
        await memory.close();
    }
});

test('authenticated skill matches require an approved readable asset and honor task ACLs', async () => {
    const { memory, manager } = await setup();
    try {
        const alice = { user_id: 'alice', agent_id: 'alice-agent' };
        const bob = { user_id: 'bob', agent_id: 'bob-agent' };
        await manager.createSkill('release', {
            skill_id: 'skill:private', name: 'Private release', description: 'Private release checklist',
            triggers: ['release'], instructions: ['Use secret steps.'], visibility: 'private', at: 1000,
        }, alice);
        const legacy = await manager.matchSkills('release', 'release checklist');
        assert.equal(legacy.some((match) => match.skill.skill_id === 'skill:private'), true, 'local callers keep legacy matching');
        assert.equal((await manager.matchSkills('release', 'release checklist', undefined, 5, { user_id: 'bob' }))
            .some((match) => match.skill.skill_id === 'skill:private'), false, 'private skill assets are unreadable to others');
        assert.equal((await manager.matchSkills('release', 'release checklist', undefined, 5, alice))
            .some((match) => match.skill.skill_id === 'skill:private'), true);

        const asset_id = 'asset:skill:skill:private';
        await manager.governAsset('release', asset_id, {
            visibility: 'task',
            bindings: [{ target_type: 'task', target_id: 'task-1', injection_mode: 'summary', priority: 0.8, required: false, enabled: true, created_by: 'alice' }],
        }, alice);
        assert.equal((await manager.matchSkills('release', 'release checklist', undefined, 5, bob)).length, 0, 'task visibility requires matching task_id');
        assert.equal((await manager.matchSkills('release', 'release checklist', undefined, 5, { ...bob, task_id: 'task-1' })).length, 1, 'task_id must be part of asset access');

        await manager.governAsset('release', asset_id, { status: 'deprecated' }, alice);
        assert.equal((await manager.matchSkills('release', 'release checklist', undefined, 5, { ...bob, task_id: 'task-1' })).length, 0, 'non-approved assets are not matched');
        assert.equal((await manager.matchSkills('release', 'release checklist')).length, 1, 'legacy matching ignores asset approval status');

        await manager.ingestProjectEvent('release', {
            kind: 'skill', topic: 'skill:orphan', text: 'Orphan release checklist', at: 2000,
            metadata: {
                skill_id: 'skill:orphan', skill_name: 'Orphan release', skill_description: 'Orphan release checklist',
                skill_version: 1, skill_status: 'active', skill_triggers: ['release'], skill_instructions: ['Orphan step.'],
                skill_agent_ids: [], skill_visibility: 'project', skill_created_at: 2000,
            },
        });
        assert.equal((await manager.matchSkills('release', 'orphan release checklist')).some((match) => match.skill.skill_id === 'skill:orphan'), true);
        assert.equal((await manager.matchSkills('release', 'orphan release checklist', undefined, 5, bob))
            .some((match) => match.skill.skill_id === 'skill:orphan'), false, 'a missing governed asset fails closed for authenticated callers');
    } finally {
        await memory.close();
    }
});

test('authenticated asset writes cannot self-approve new assets or cross-target bindings', async () => {
    const { memory, manager } = await setup();
    try {
        const alice = { user_id: 'alice', agent_id: 'alice-agent', task_id: 'alice-task', framework: 'opencode' };
        const bob = { user_id: 'bob', agent_id: 'bob-agent' };
        const base = {
            type: 'llm_wiki' as const, name: 'Runbook', description: 'Release runbook', owner_id: 'alice',
            source_type: 'test', content_ref: 'longmemory://runbook',
        };
        await assert.rejects(manager.registerAsset('release', {
            ...base, asset_id: 'asset:self-approved', status: 'approved',
        }, alice), (error: unknown) => is_permission_error(error) && /new assets cannot be self-approved/.test(error.message));
        assert.equal(await manager.getAsset('release', 'asset:self-approved'), null);

        const local = await manager.registerAsset('release', {
            ...base, asset_id: 'asset:local-approved', status: 'approved',
            bindings: [{ target_type: 'agent', target_id: 'other-agent', injection_mode: 'summary', priority: 0.5, required: false, enabled: true, created_by: 'local' }],
        });
        assert.equal(local.status, 'approved');
        assert.equal(local.bindings[0].target_id, 'other-agent');

        const modes = ['summary', 'tool', 'reference'] as const;
        const targets = [
            { target_type: 'agent' as const, target_id: 'bob-agent' },
            { target_type: 'task' as const, target_id: 'other-task' },
            { target_type: 'framework' as const, target_id: 'other-framework' },
        ];
        for (const mode of modes) for (const target of targets) {
            await assert.rejects(manager.registerAsset('release', {
                ...base, asset_id: `asset:cross-${mode}-${target.target_type}`, status: 'draft',
                bindings: [{ ...target, injection_mode: mode, priority: 0.5, required: false, enabled: true, created_by: 'alice' }],
            }, alice), /permission denied for binding asset/);
        }
        await assert.rejects(manager.registerAsset('release', {
            ...base, asset_id: 'asset:cross-direct', status: 'draft',
            bindings: [{ target_type: 'agent', target_id: 'bob-agent', injection_mode: 'direct', priority: 0.5, required: false, enabled: true, created_by: 'alice' }],
        }, alice), /permission denied for direct injection/);

        const own = await manager.registerAsset('release', {
            ...base, asset_id: 'asset:own-binding', status: 'draft',
            bindings: [{ target_type: 'agent', target_id: 'alice-agent', injection_mode: 'summary', priority: 0.5, required: false, enabled: true, created_by: 'alice' }],
        }, alice);
        assert.equal(own.bindings[0].target_id, 'alice-agent');
        // An existing asset's owner may approve it and, as a manager, add non-direct bindings.
        const approved = await manager.governAsset('release', own.asset_id, { status: 'approved' }, alice);
        assert.equal(approved.status, 'approved');
        const governed = await manager.governAsset('release', own.asset_id, {
            bindings: [{ target_type: 'agent', target_id: 'bob-agent', injection_mode: 'summary', priority: 0.5, required: false, enabled: true, created_by: 'alice' }],
        }, alice);
        assert.equal(governed.bindings[0].target_id, 'bob-agent');
        await assert.rejects(manager.governAsset('release', own.asset_id, {
            bindings: [{ target_type: 'agent', target_id: 'bob-agent', injection_mode: 'direct', priority: 0.5, required: false, enabled: true, created_by: 'alice' }],
        }, alice), /permission denied for direct injection/);

        // Explicit manage ACL holders can approve and rebind an existing asset.
        await manager.registerAsset('release', { ...base, asset_id: 'asset:managed', status: 'draft' });
        await manager.governAsset('release', 'asset:managed', {
            acl: [{ subject_type: 'user', subject_id: 'bob', permissions: ['manage'], effect: 'allow' }],
        });
        const bob_managed = await manager.governAsset('release', 'asset:managed', {
            status: 'approved',
            bindings: [{ target_type: 'agent', target_id: 'carol-agent', injection_mode: 'reference', priority: 0.5, required: false, enabled: true, created_by: 'bob' }],
        }, bob);
        assert.equal(bob_managed.status, 'approved');
        assert.equal(bob_managed.bindings[0].target_id, 'carol-agent');
        assert.equal(bob_managed.owner_id, 'alice', 'governance must not transfer ownership');
    } finally {
        await memory.close();
    }
});

test('hydrated project state excludes restricted asset events from shared rebuilds', async () => {
    const { memory, manager } = await setup();
    try {
        const secret = await manager.registerAsset('release', {
            asset_id: 'asset:restricted-secret', type: 'llm_wiki', name: 'Restricted wiki',
            description: 'restricted launch key do not leak', owner_id: 'alice', source_type: 'test',
            content_ref: 'longmemory://restricted', visibility: 'restricted', status: 'approved',
        });
        const denied = await manager.registerAsset('release', {
            asset_id: 'asset:denied-secret', type: 'llm_wiki', name: 'Denied wiki',
            description: 'denied secret body', owner_id: 'alice', source_type: 'test',
            content_ref: 'longmemory://denied', visibility: 'project', status: 'approved',
            acl: [{ subject_type: 'user', subject_id: 'bob', permissions: ['read'], effect: 'deny' }],
        });
        const open = await manager.registerAsset('release', {
            asset_id: 'asset:open-wiki', type: 'llm_wiki', name: 'Open wiki',
            description: 'open wiki body', owner_id: 'alice', source_type: 'test',
            content_ref: 'longmemory://open', visibility: 'project', status: 'approved',
        });
        const config = { tenant_id: 'default', project_id: 'release', name: 'Release' };
        const rebuilt = new project_memory({ memory, ...config });
        await rebuilt.openProject(config);
        await assert.rejects(rebuilt.explainProjectMemory('release', secret.node_id),
            (error: unknown) => is_not_found_error(error));
        await assert.rejects(rebuilt.explainProjectMemory('release', denied.node_id),
            (error: unknown) => is_not_found_error(error));
        assert.equal((await rebuilt.explainProjectMemory('release', open.node_id)).node?.id, open.node_id);

        const context = await rebuilt.getProjectContext(
            'release', 'launch key access wiki', 4096, undefined, undefined,
            { user_id: 'bob' },
        );
        const serialized = JSON.stringify(context);
        assert.equal(serialized.includes('restricted launch key do not leak'), false);
        assert.equal(serialized.includes('denied secret body'), false);
    } finally {
        await memory.close();
    }
});
