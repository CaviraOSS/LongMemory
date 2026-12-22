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
*  file  : src/mcp/tools/asset_access.test.ts
*  usage : verifies private and ACL-denied assets stay out of recall and explain in a team space
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { control_db } from '../../control/control_db.js';
import { create_space_catalog, type catalog_identity } from '../../control/space_catalog.js';
import { mcp_runtime } from '../runtime.js';
import { register_explain_tool } from './explain.js';
import { register_manage_asset_tool } from './manage_asset.js';
import { register_recall_tool } from './recall.js';

type captured = { name: string; handler: (input: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }> };

const capture_server = () => {
    const tools: captured[] = [];
    const server = {
        registerTool(name: string, _config: unknown, handler: captured['handler']) {
            tools.push({ name, handler });
        },
    };
    return { server: server as any, tools };
};

const parse = (result: { content: Array<{ text: string }> }): any => JSON.parse(result.content[0].text);

const fixture = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-asset-access-'));
    const db = new control_db(join(directory, 'control.db'));
    db.create_user({ id: 'alice', display_name: 'Alice' });
    db.create_user({ id: 'bob', display_name: 'Bob' });
    db.create_team({ id: 'core', name: 'Core' });
    db.add_member('core', 'alice', 'member');
    db.add_member('core', 'bob', 'member');
    const catalog = create_space_catalog({ db_path: join(directory, 'memory.db'), tenant_id: 'default', control: db, memory: {} });
    const identity = (user_id: string): catalog_identity => {
        const auth = catalog.authenticate_token(db.create_token({ user_id, label: user_id }).token);
        if (!auth.ok) throw new Error(`authentication failed: ${auth.code}`);
        return auth.identity;
    };
    const tools_for = (user_id: string) => {
        const runtime = new mcp_runtime({ catalog, identity: identity(user_id), tenant_id: 'default', space_id: 'team:core', space_explicit: true });
        const { server, tools } = capture_server();
        register_manage_asset_tool(server, runtime);
        register_recall_tool(server, runtime);
        register_explain_tool(server, runtime);
        return {
            runtime,
            manage: tools.find((tool) => tool.name === 'longmemory_manage_asset')!.handler,
            recall: tools.find((tool) => tool.name === 'longmemory_recall')!.handler,
            explain: tools.find((tool) => tool.name === 'longmemory_explain')!.handler,
        };
    };
    return {
        alice: tools_for('alice'),
        bob: tools_for('bob'),
        close: async () => {
            await catalog.close();
            db.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
};

const asset = (overrides: Record<string, unknown> = {}) => ({
    space: 'team:core', project_id: 'release', type: 'llm_wiki', name: 'Launch runbook',
    description: 'Secret keys for the launch window', source_type: 'manual', content_ref: 'longmemory://runbook',
    ...overrides,
});

test('a teammate cannot recall or explain another user\'s private asset', async () => {
    const f = fixture();
    try {
        const created = parse(await f.alice.manage({ action: 'register', ...asset(), visibility: 'private', payload: { secret: 'keys' } }));
        const node_id = created.asset.node_id as string;

        const recalled = parse(await f.bob.recall({ space: 'team:core', project_id: 'release', query: 'launch runbook secret keys', mode: 'associative', token_budget: 2048 }));
        const ids = (recalled.items ?? []).map((item: { node: { id: string } }) => item.node.id);
        assert.equal(ids.includes(node_id), false, 'a private asset must not appear in a teammate\'s recall');

        await assert.rejects(f.bob.explain({ space: 'team:core', memory_id: node_id }), /permission denied/);
        const owned = parse(await f.alice.explain({ space: 'team:core', memory_id: node_id }));
        assert.equal(owned.node.id, node_id);
    } finally {
        await f.close();
    }
});

test('an ACL deny beats project visibility in recall and explain', async () => {
    const f = fixture();
    try {
        const created = parse(await f.alice.manage({
            action: 'register', ...asset({ name: 'Shared runbook' }), visibility: 'project',
            acl: [{ subject_type: 'user', subject_id: 'bob', permissions: ['read'], effect: 'deny' }],
        }));
        const node_id = created.asset.node_id as string;

        const recalled = parse(await f.bob.recall({ space: 'team:core', project_id: 'release', query: 'shared runbook', mode: 'associative', token_budget: 2048 }));
        const ids = (recalled.items ?? []).map((item: { node: { id: string } }) => item.node.id);
        assert.equal(ids.includes(node_id), false, 'an explicit deny must remove the asset from recall');
        await assert.rejects(f.bob.explain({ space: 'team:core', memory_id: node_id }), /permission denied/);
    } finally {
        await f.close();
    }
});

test('a project-visible asset stays readable by teammates', async () => {
    const f = fixture();
    try {
        const created = parse(await f.alice.manage({ action: 'register', ...asset({ name: 'Public runbook' }), visibility: 'project' }));
        const explained = parse(await f.bob.explain({ space: 'team:core', memory_id: created.asset.node_id }));
        assert.equal(explained.node.id, created.asset.node_id);
    } finally {
        await f.close();
    }
});
