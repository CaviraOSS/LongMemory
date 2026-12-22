import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMemory } from '../../core/create_memory.js';
import { create_cli_context, memory_config, project_for_context, with_project } from './cli_context.js';
import { parse_argv } from './config_loader.js';

const io = { stdout: () => { }, stderr: () => { }, terminal: false };

test('memory_config threads the resolved tenant and user identity', () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-cli-identity-'));
    try {
        const context = create_cli_context(parse_argv(['status', '--cwd', root]), {
            LONGMEMORY_TENANT_ID: 'tenant-x', LONGMEMORY_USER_ID: 'alice',
        }, io);
        assert.equal(context.tenant_id, 'tenant-x');
        assert.equal(context.user_id, 'alice');
        const config = memory_config(context);
        assert.equal(config.tenant_id, 'tenant-x');
        assert.equal(config.user_id, 'alice');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('project_for_context uses shared identity and a readonly project open for dry runs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-cli-project-'));
    const env = { LONGMEMORY_TENANT_ID: 'tenant-x', LONGMEMORY_USER_ID: 'alice' };
    try {
        const writer_context = create_cli_context(parse_argv(['project', 'init', '--cwd', root, '--db', 'project.db', '--project', 'release']), env, io);
        const project = await with_project(writer_context, async (manager) => {
            await manager.ingestProjectEvent('release', { kind: 'decision', text: 'Ship monthly.', topic: 'cadence' });
            return manager.getProject('release');
        });
        assert.equal(project.tenant_id, 'tenant-x');

        const inspect = createMemory({ store: 'sqlite', db_path: join(root, 'project.db'), tenant_id: 'tenant-x', user_id: 'alice' });
        const worlds = await inspect.listWorlds();
        assert.equal(worlds.find((world) => world.metadata.hierarchy === 'project' && world.metadata.project_id === 'release')?.metadata.tenant_id, 'tenant-x');
        await inspect.close();

        const dry_context = create_cli_context(parse_argv(['connectors', 'sync', 'docs', '--dry-run', '--cwd', root, '--db', 'project.db', '--project', 'release']), env, io);
        const handle = await project_for_context(dry_context, { readonly: true });
        try {
            assert.equal(handle.project.getProject('release').tenant_id, 'tenant-x');
            assert.equal((await handle.project.getProjectDecisions('release')).length, 1);
            await assert.rejects(
                handle.project.createProject({ tenant_id: 'tenant-x', project_id: 'missing', name: 'Missing' }),
                { message: /^project hierarchy does not exist and the memory is read-only: missing$/ },
            );
            await assert.rejects(handle.project.ingestProjectEvent('release', { kind: 'decision', text: 'Should not write.', topic: 'write' }));
        } finally {
            await handle.close();
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('a readonly project context refuses a missing hierarchy without creating worlds', async () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-cli-readonly-missing-'));
    try {
        const db_path = join(root, 'empty.db');
        await createMemory({ store: 'sqlite', db_path }).close();
        const context = create_cli_context(parse_argv(['connectors', 'sync', 'docs', '--dry-run', '--cwd', root, '--db', 'empty.db', '--project', 'missing']), {}, io);
        await assert.rejects(project_for_context(context, { readonly: true }), { message: /^project hierarchy does not exist: missing$/ });
        const memory = createMemory({ store: 'sqlite', db_path });
        assert.equal((await memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
        await memory.close();
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
