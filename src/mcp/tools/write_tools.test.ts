/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ / __ `__ / __ / ___/ / / /
*   / /___/ /_/ / / / /_/ / / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2022  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/mcp/tools/write_tools.test.ts
*  usage : verifies write tools enforce writable spaces and token identity
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import { create_space_catalog, type catalog_identity } from '../../control/space_catalog.js';
import { control_db } from '../../control/control_db.js';
import { mcp_runtime } from '../runtime.js';
import { register_ingest_tool } from './ingest.js';
import { register_recall_tool } from './recall.js';
import { register_remember_decision_tool } from './remember_decision.js';
import { register_update_task_state_tool } from './update_task_state.js';
import { register_manage_skill_tool } from './manage_skill.js';

type captured = { name: string; handler: (input: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }> };

const capture_server = () => {
    const tools: captured[] = [];
    const server = {
        registerTool(name: string, _config: unknown, handler: captured['handler']) {
            tools.push({ name, handler });
        },
    };
    return { server: server as any, tools };
};

const fixture = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-write-tools-'));
    const db = new control_db(join(directory, 'control.db'));
    db.create_user({ id: 'alice', display_name: 'Alice' });
    db.create_team({ id: 'core', name: 'Core' });
    db.create_team({ id: 'readers', name: 'Readers' });
    db.add_member('core', 'alice', 'admin');
    db.add_member('readers', 'alice', 'viewer');
    const alice_token = db.create_token({ user_id: 'alice', label: 'alice-write' }).token;
    const catalog = create_space_catalog({ db_path: join(directory, 'memory.db'), tenant_id: 'default', control: db, memory: {} });
    const auth = catalog.authenticate_token(alice_token);
    if (!auth.ok) throw new Error(`authentication failed: ${auth.code}`);
    const identity: catalog_identity = auth.identity;
    const runtime = (space_id?: string) => new mcp_runtime({
        catalog, identity, tenant_id: 'default',
        ...(space_id ? { space_id } : {}),
    });
    return {
        catalog, identity, runtime,
        close: async () => {
            await catalog.close();
            db.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
};

const parse = (result: { content: Array<{ text: string }> }): any => JSON.parse(result.content[0].text);

test('a viewer cannot write to a read-only space and no rows are written', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);
    register_remember_decision_tool(server, runtime);
    register_update_task_state_tool(server, runtime);
    register_manage_skill_tool(server, runtime);

    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    await assert.rejects(
        ingest({ text: 'note', source: 'test', space: 'team:readers' }),
        /not writable|read-only|space_forbidden/i,
    );
    const project_context = tools.find((tool) => tool.name === 'longmemory_remember_decision')!.handler;
    await assert.rejects(
        project_context({ project_id: 'release', decision: 'ship', reason: 'because', space: 'team:readers' }),
        /not writable|read-only|space_forbidden/i,
    );
    assert.equal((await runtime.memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await f.close();
});

test('a member writes to team core and readers do not see it from personal', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);
    register_recall_tool(server, runtime);

    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    const result = parse(await ingest({ text: 'team deploy runbook', source: 'test', space: 'team:core' }));
    assert.equal(result.space, 'team:core');
    assert.equal(result.space_label, 'Core');
    assert.ok(result.memory_id);

    const recall = tools.find((tool) => tool.name === 'longmemory_recall')!.handler;
    const core_hits = parse(await recall({ query: 'deploy', mode: 'strict', token_budget: 256, space: 'team:core' }));
    const personal_hits = parse(await recall({ query: 'deploy', mode: 'strict', token_budget: 256, space: 'personal' }));
    assert.ok((core_hits.items ?? []).length > 0);
    assert.equal((personal_hits.items ?? []).length, 0);
    await f.close();
});

test('space all is rejected by every write tool', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);
    register_remember_decision_tool(server, runtime);
    register_update_task_state_tool(server, runtime);
    register_manage_skill_tool(server, runtime);

    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    await assert.rejects(ingest({ text: 'note', source: 'test', space: 'all' }), /space all is not writable/);
    const decision = tools.find((tool) => tool.name === 'longmemory_remember_decision')!.handler;
    await assert.rejects(decision({ project_id: 'release', decision: 'ship', reason: 'because', space: 'all' }), /space all is not writable/);
    const task = tools.find((tool) => tool.name === 'longmemory_update_task_state')!.handler;
    await assert.rejects(task({ project_id: 'release', task: 'ship', status: 'open', space: 'all' }), /space all is not writable/);
    const skill = tools.find((tool) => tool.name === 'longmemory_manage_skill')!.handler;
    await assert.rejects(skill({ action: 'archive', project_id: 'release', skill_id: 's1', space: 'all' }), /space all is not writable/);
    await f.close();
});

test('a mismatched user_id fails with identity_mismatch', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);

    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    await assert.rejects(
        ingest({ text: 'note', source: 'test', user_id: 'bob', space: 'personal' }),
        (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal((error as any).code, 'identity_mismatch');
            return true;
        },
    );
    await f.close();
});

test('the first write creates the project hierarchy that a read did not', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);

    assert.equal(await runtime.find_project('release'), null);
    assert.equal((await runtime.memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);

    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    const result = parse(await ingest({ text: 'decision: release on friday', source: 'test', project_id: 'release', space: 'personal' }));
    assert.equal(result.project_id, 'release');

    const worlds = await runtime.memory.listWorlds();
    assert.ok(worlds.some((world) => world.metadata.project_id === 'release' && world.metadata.hierarchy === 'project'));
    const project = await runtime.find_project('release');
    assert.equal(project?.getProject('release').project_id, 'release');
    await f.close();
});
test('two identical ingests without project_id in the same millisecond return the same memory', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);
    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    const now = mock.method(Date, 'now', () => 1_790_000_000_000);
    try {
        const input = { text: 'The release artifact is signed before tagging.', source: 'test' };
        const [first, second] = await Promise.all([ingest(input), ingest(input)]);
        assert.equal(parse(second).memory_id, parse(first).memory_id, 'an identical repeat should return the memory the first ingest wrote');
    } finally {
        now.mock.restore();
        await f.close();
    }
});

test('an ingest without project_id audits the default project it wrote to', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);
    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    const reply = parse(await ingest({ text: 'The release artifact is signed before tagging.', source: 'test' }));
    assert.equal(typeof reply.project_id, 'string');
    const entry = runtime.audit.entries().at(-1);
    assert.equal(entry?.tool, 'longmemory_ingest');
    assert.equal(entry?.project_id, reply.project_id, 'the audit entry must name the project the ingest wrote');
    await f.close();
});

test('memory management refuses a read-only space', async () => {
    const f = fixture();
    const { server, tools } = capture_server();
    const { register_manage_memory_tool } = await import('./manage_memory.js');
    register_manage_memory_tool(server, f.runtime());
    const manage = tools.find((tool) => tool.name === 'longmemory_manage_memory')!.handler;
    await assert.rejects(manage({ action: 'archive', project_id: 'p', memory_id: 'id', space: 'team:readers' }), /not writable|read-only|space_forbidden/i);
    await f.close();
});

test('asset registration enforces manage permission on existing assets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'longmemory-asset-auth-'));
    const db = new control_db(join(dir, 'control.db'));
    db.create_user({ id: 'alice', display_name: 'Alice' });
    db.create_user({ id: 'bob', display_name: 'Bob' });
    db.create_team({ id: 'core', name: 'Core' });
    db.add_member('core', 'alice', 'member');
    db.add_member('core', 'bob', 'member');
    const catalog = create_space_catalog({ db_path: join(dir, 'memory.db'), tenant_id: 'default', control: db, memory: {} });
    const aAuth = catalog.authenticate_token(db.create_token({ user_id: 'alice', label: 'a' }).token);
    const bAuth = catalog.authenticate_token(db.create_token({ user_id: 'bob', label: 'b' }).token);
    if (!aAuth.ok || !bAuth.ok) throw new Error('auth failed');
    const { register_manage_asset_tool } = await import('./manage_asset.js');
    const { register_asset_catalog_tool } = await import('./asset_catalog.js');
    const aCap = capture_server();
    register_manage_asset_tool(aCap.server, new mcp_runtime({ catalog, identity: aAuth.identity, tenant_id: 'default' }));
    const bCap = capture_server();
    const bRt = new mcp_runtime({ catalog, identity: bAuth.identity, tenant_id: 'default' });
    register_manage_asset_tool(bCap.server, bRt);
    register_asset_catalog_tool(bCap.server, bRt);
    const aManage = aCap.tools.find((t) => t.name === 'longmemory_manage_asset')!.handler;
    const bManage = bCap.tools.find((t) => t.name === 'longmemory_manage_asset')!.handler;
    const bCat = bCap.tools.find((t) => t.name === 'longmemory_asset_catalog')!.handler;
    const base = { space: 'team:core', project_id: 'release', type: 'llm_wiki', name: 'Runbook', description: 'Keys', source_type: 'manual', content_ref: 'longmemory://r' };
    const created = parse(await aManage({ action: 'register', ...base, visibility: 'private', payload: { secret: 's' } }));
    await assert.rejects(bManage({ action: 'register', ...base, asset_id: created.asset.asset_id, visibility: 'project' }), /permission denied/i);
    await assert.rejects(bManage({ action: 'register', ...base, visibility: 'project' }), /permission denied/i);
    await assert.rejects(bCat({ action: 'get', space: 'team:core', project_id: 'release', asset_id: created.asset.asset_id }), /not found or is not accessible/i);
    const updated = parse(await aManage({ action: 'register', ...base, asset_id: created.asset.asset_id, description: 'Updated' }));
    assert.equal(updated.asset.owner_id, 'alice');
    assert.equal(updated.asset.payload.secret, 's');
    await catalog.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
});
