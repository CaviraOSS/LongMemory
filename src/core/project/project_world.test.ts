import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMemory } from '../create_memory.js';
import { project_memory } from './project_memory.js';
import {
    default_project_contract,
    normalize_project_contract,
    project_contract_for_level,
    project_contract_to_memory,
    project_hierarchy,
    type ProjectMemoryContract,
} from './project_world.js';

test('project contract mapping uses every visibility and capability field explicitly', () => {
    const mapped = project_contract_to_memory({
        visible_to_project_agents: true,
        visible_to_user: false,
        visible_to_team: true,
        use_for_code_generation: false,
        use_for_planning: true,
        use_for_debugging: false,
        use_for_decision_making: false,
        requires_source_citation: false,
        freshness_required: true,
    }, 'release');
    assert.equal(mapped.use_for_reasoning, true);
    assert.equal(mapped.use_for_personalization, true, 'team visibility grants personalization');
    assert.equal(mapped.use_for_prediction, true);
    assert.equal(mapped.requires_grounding, false);
    assert.equal(mapped.source_required, false);
    assert.equal(mapped.expires_if_unconfirmed, true);
    assert.deepEqual(mapped.source_permission?.project_ids, ['release']);

    const no_reasoning = project_contract_to_memory({
        ...default_project_contract(),
        visible_to_project_agents: false,
    }, 'release');
    assert.equal(no_reasoning.use_for_reasoning, false, 'project-agent visibility gates reasoning');

    const no_capabilities = project_contract_to_memory({
        ...default_project_contract(),
        use_for_code_generation: false,
        use_for_planning: false,
        use_for_debugging: false,
        use_for_decision_making: false,
    }, 'release');
    assert.equal(no_capabilities.use_for_reasoning, false);
    assert.equal(no_capabilities.use_for_prediction, false);
});

test('project hierarchy gives shared worlds disabled project-agent flags and stores the root contract', () => {
    const config = { tenant_id: 'tenant-a', organization_id: 'org-a', project_id: 'release', name: 'Release' };
    const contract = {
        ...default_project_contract(),
        visible_to_project_agents: false,
        visible_to_team: false,
        freshness_required: false,
    };
    const worlds = project_hierarchy(config, contract, 100);
    const by_level = (level: string) => worlds.find((world) => world.metadata.hierarchy === level)!;
    for (const level of ['tenant', 'organization'] as const) {
        const shared = by_level(level);
        assert.equal(shared.contracts.use_for_reasoning, false);
        assert.equal(shared.contracts.expires_if_unconfirmed, false);
        assert.equal(shared.contracts.requires_grounding, true);
        assert.equal(shared.contracts.use_for_personalization, true);
    }
    const project = by_level('project');
    assert.equal(project.contracts.use_for_reasoning, false);
    assert.equal(project.contracts.use_for_prediction, true, 'planning stays enabled independently of project-agent visibility');
    assert.equal(project.contracts.use_for_personalization, true);
    assert.deepEqual(project.metadata.contract, contract);
    assert.deepEqual(by_level('repositories').contracts, project.contracts);
    assert.equal(project_contract_for_level(contract, 'organization').visible_to_project_agents, false);
    assert.equal(project_contract_for_level(contract, 'project').visible_to_project_agents, false);

    const agent_contract = {
        ...default_project_contract(),
        use_for_code_generation: false,
        use_for_planning: true,
        use_for_debugging: false,
        use_for_decision_making: false,
    };
    const agent_worlds = project_hierarchy(config, agent_contract, 100);
    assert.equal(agent_worlds.find((world) => world.metadata.hierarchy === 'tenant')!.contracts.use_for_reasoning, false);
    assert.equal(agent_worlds.find((world) => world.metadata.hierarchy === 'organization')!.contracts.use_for_reasoning, false);
    assert.equal(agent_worlds.find((world) => world.metadata.hierarchy === 'project')!.contracts.use_for_reasoning, true);
    assert.equal(agent_worlds.find((world) => world.metadata.hierarchy === 'tasks')!.contracts.use_for_prediction, true);
});

test('normalize_project_contract fills defaults and ignores invalid values', () => {
    const normalized = normalize_project_contract({
        visible_to_project_agents: false,
        use_for_planning: 'yes' as unknown as boolean,
    });
    assert.equal(normalized.visible_to_project_agents, false);
    assert.equal(normalized.use_for_planning, true);
    assert.equal(normalize_project_contract(null).freshness_required, true);
    assert.equal(normalize_project_contract([] as unknown as Partial<ProjectMemoryContract>).visible_to_user, true);
});

test('project contract persists on the root world and reopens with config overrides', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-project-contract-'));
    const db_path = join(directory, 'memory.db');
    try {
        let memory = createMemory({ store: 'sqlite', db_path });
        const config = { tenant_id: 'tenant-a', organization_id: 'org-a', project_id: 'release', name: 'Release', description: 'Release project' };
        let manager = new project_memory({ memory, ...config });
        const created = await manager.createProject({ ...config, contract: { visible_to_team: false, freshness_required: false } });
        assert.equal(created.contract.visible_to_team, false);
        assert.equal(created.contract.freshness_required, false);
        assert.equal(created.contract.visible_to_user, true);
        const worlds = await memory.listWorlds();
        const root = worlds.find((world) => world.metadata.hierarchy === 'project' && world.metadata.project_id === 'release')!;
        assert.deepEqual(root.metadata.contract, created.contract);
        assert.equal(worlds.find((world) => world.metadata.hierarchy === 'tenant')!.contracts.use_for_reasoning, false);
        assert.equal(worlds.find((world) => world.metadata.hierarchy === 'documents')!.contracts.use_for_personalization, true);
        await memory.close();

        memory = createMemory({ store: 'sqlite', db_path });
        manager = new project_memory({ memory, ...config });
        const reopened = await manager.openProject({ ...config, contract: { use_for_planning: false } });
        assert.equal(reopened.contract.visible_to_team, false, 'stored contract must survive reopening');
        assert.equal(reopened.contract.freshness_required, false);
        assert.equal(reopened.contract.use_for_planning, false, 'config overrides merge over the stored contract');
        assert.equal(reopened.contract.use_for_code_generation, true);
        await memory.close();
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
