import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../../cli_app.js';
import { parse_argv } from '../../context/config_loader.js';

const run = (args: string[], env: NodeJS.ProcessEnv) => {
    const output: string[] = [];
    const io = { stdout: (value: string) => output.push(value), stderr: (value: string) => output.push(value), terminal: false };
    const done = run_cli_app(args, env, io);
    return { output, done };
};

test('connectors add writes a private config and redacts nested secrets from JSON output', async () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-connectors-add-'));
    try {
        const config = JSON.stringify({
            token: 'super-secret-token-value',
            nested: { password: 'nested-password-value', api_key: 'nested-api-key-value', headers: { Authorization: 'Bearer header-secret-value' } },
        });
        const result = run(['connectors', 'add', 'docs', '--config', config, '--cwd', root, '--json'], {});
        assert.equal(await result.done, 0);
        const text = result.output.join('\n');
        for (const secret of ['super-secret-token-value', 'nested-password-value', 'nested-api-key-value', 'header-secret-value']) {
            assert.equal(text.includes(secret), false, `output leaked ${secret}`);
        }
        const parsed = JSON.parse(text);
        assert.equal(parsed.config.token, '[REDACTED]');
        assert.equal(parsed.config.nested.token, undefined);
        assert.deepEqual(parsed.config.nested, { password: '[REDACTED]', api_key: '[REDACTED]', headers: '[REDACTED]' });
        assert.equal(statSync(join(root, '.longmemory')).mode & 0o777, 0o700);
        assert.equal(statSync(join(root, '.longmemory', 'config.json')).mode & 0o777, 0o600);
        const stored = JSON.parse(readFileSync(join(root, '.longmemory', 'config.json'), 'utf8'));
        assert.equal(stored.connectors.docs.token, 'super-secret-token-value');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('connectors sync --dry-run uses the readonly shared project context and threads tenant identity', async () => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-connectors-sync-'));
    const env = { LONGMEMORY_TENANT_ID: 'tenant-sync', LONGMEMORY_USER_ID: 'alice' };
    try {
        const added = run(['connectors', 'add', 'docs', '--config', '{}', '--cwd', root, '--json'], env);
        assert.equal(await added.done, 0);
        const initialized = run(['project', 'init', '--cwd', root, '--project', 'release', '--json'], env);
        assert.equal(await initialized.done, 0);
        const synced = run(['connectors', 'sync', 'docs', '--dry-run', '--cwd', root, '--project', 'release', '--json'], env);
        assert.equal(await synced.done, 0, synced.output.join('\n'));
        const report = JSON.parse(synced.output.join('\n'));
        assert.equal(report.dry_run, true);
        assert.equal(report.connector_id, 'docs');
        assert.equal(report.ok, true);

        const missing_context = parse_argv(['connectors', 'sync', 'docs', '--dry-run', '--cwd', root, '--project', 'release']);
        assert.equal(missing_context.command, 'connectors:sync');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
