import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { load_local_config, parse_argv, resolved_config, save_local_config } from './config_loader.js';

test('save_local_config writes atomically with a private directory and file mode', () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-config-'));
    try {
        const path = save_local_config(root, { tenant_id: 'team-a', user_id: 'alice', connectors: { docs: { token: 'secret' } } });
        assert.equal(statSync(join(root, '.longmemory')).mode & 0o777, 0o700);
        assert.equal(statSync(path).mode & 0o777, 0o600);
        assert.deepEqual(load_local_config(root), { tenant_id: 'team-a', user_id: 'alice', connectors: { docs: { token: 'secret' } } });

        save_local_config(root, { tenant_id: 'team-b' });
        assert.equal(statSync(path).mode & 0o777, 0o600);
        assert.deepEqual(readdirSync(join(root, '.longmemory')), ['config.json'], 'atomic writes must not leave temp files behind');
        assert.equal(load_local_config(root).tenant_id, 'team-b');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('resolved_config resolves tenant identity from env and local config in precedence order', () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-config-tenant-'));
    try {
        const args = parse_argv(['status', '--cwd', root]);
        assert.equal(resolved_config(args, {}).tenant_id, 'default');
        save_local_config(root, { tenant_id: 'local-tenant', user_id: 'local-user' });
        assert.equal(resolved_config(args, {}).tenant_id, 'local-tenant');
        assert.equal(resolved_config(args, { OM_TENANT_ID: 'om-tenant' }).tenant_id, 'om-tenant');
        assert.equal(resolved_config(args, { OM_TENANT_ID: 'om-tenant', LONGMEMORY_TENANT_ID: 'env-tenant' }).tenant_id, 'env-tenant');
        assert.equal(resolved_config(args, { LONGMEMORY_TENANT_ID: '  ' }).tenant_id, 'local-tenant');
        assert.equal(resolved_config(args, { LONGMEMORY_USER_ID: 'env-user' }).user_id, 'env-user');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
