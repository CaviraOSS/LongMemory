import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse as parse_yaml } from 'yaml';
import { run_cli_app } from '../cli_app.js';

const with_home = async <T>(operation: (home: string) => Promise<T>): Promise<T> => {
    const home = mkdtempSync(join(tmpdir(), 'lm-connect-'));
    const previous = process.env.HOME;
    process.env.HOME = home;
    try { return await operation(home); } finally {
        if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous;
        rmSync(home, { recursive: true, force: true });
    }
};

const run = async (argv: string[], cwd?: string) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await run_cli_app(['connect', ...argv, '--json'], {}, { stdout: (value) => stdout.push(value), stderr: (value) => stderr.push(value), terminal: false });
    const text = stdout.join('');
    return { code, out: text ? JSON.parse(text) : undefined, stderr: stderr.join('') };
};

test('connect writes the cursor MCP config and a second run reports it already configured', () => with_home(async (home) => {
    const first = await run(['cursor', '--yes']);
    assert.equal(first.code, 0);
    assert.equal(first.out.action, 'created');
    assert.equal(first.out.path, join(home, '.cursor', 'mcp.json'));
    const written = JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(written.mcpServers.longmemory, { command: 'npx', args: ['-y', 'longmemory@latest', 'mcp', '--project', 'current'] });

    const second = await run(['cursor', '--yes']);
    assert.equal(second.code, 0);
    assert.equal(second.out.action, 'already configured');
    assert.equal(second.out.changed, false);
}));

test('connect keeps existing servers and settings when merging', () => with_home(async (home) => {
    mkdirSync(join(home, '.cursor'), { recursive: true });
    writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'other-mcp' } } }));
    const result = await run(['cursor', '--yes']);
    assert.equal(result.out.action, 'updated');
    const merged = JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'));
    assert.equal(merged.theme, 'dark');
    assert.equal(merged.mcpServers.other.command, 'other-mcp');
    assert.equal(merged.mcpServers.longmemory.command, 'npx');
}));

test('connect writes block YAML for goose and merges into an existing file', () => with_home(async (home) => {
    const config_path = join(home, '.config', 'goose', 'config.yaml');
    mkdirSync(join(home, '.config', 'goose'), { recursive: true });
    writeFileSync(config_path, 'extensions:\n  developer:\n    enabled: true\n');
    const result = await run(['goose', '--yes']);
    assert.equal(result.out.action, 'updated');
    const text = readFileSync(config_path, 'utf8');
    assert.match(text, /^extensions:\n  developer:/);
    const parsed = parse_yaml(text) as { extensions: Record<string, { enabled: boolean; cmd?: string; args?: string[] }> };
    assert.equal(parsed.extensions.developer.enabled, true);
    assert.equal(parsed.extensions.longmemory.cmd, 'npx');
    assert.deepEqual(parsed.extensions.longmemory.args, ['-y', 'longmemory@latest', 'mcp', '--project', 'current']);
}));

test('connect inserts into an existing openhands [mcp] stdio_servers array', () => with_home(async (home) => {
    const config_path = join(home, '.openhands', 'config.toml');
    mkdirSync(join(home, '.openhands'), { recursive: true });
    writeFileSync(config_path, '[mcp]\nstdio_servers = [\n  { name = "other", command = "uvx", args = ["other-mcp"] },\n]\n');
    const result = await run(['openhands', '--yes']);
    assert.equal(result.out.action, 'updated');
    const text = readFileSync(config_path, 'utf8');
    assert.match(text, /name = "other"/);
    assert.match(text, /name = "longmemory"/);
    assert.match(text, /\},\n    \{ name = "longmemory", command = "npx"/);
}));

test('connect reports the manual command for hosts without a config file it writes', () => with_home(async () => {
    const result = await run(['hermes']);
    assert.equal(result.code, 0);
    assert.equal(result.out.automatic, false);
    assert.match(result.out.command, /hermes mcp add longmemory --command npx/);
}));

test('connect --print and --dry-run report the snippet without writing a file', () => with_home(async (home) => {
    const printed = await run(['cursor', '--yes', '--print']);
    assert.equal(printed.out.written, false);
    assert.equal(existsSync(join(home, '.cursor', 'mcp.json')), false);
    const dry = await run(['cursor', '--yes', '--dry-run']);
    assert.equal(dry.code, 0);
    assert.equal(existsSync(join(home, '.cursor', 'mcp.json')), false);
}));

test('connect rejects an unknown host and --list names every host', () => with_home(async () => {
    const unknown = await run(['not-a-real-tool']);
    assert.notEqual(unknown.code, 0);
    const list = await run(['--list']);
    assert.equal(list.code, 0);
    const ids = list.out.hosts.map((host: { id: string }) => host.id);
    assert.ok(ids.includes('cursor') && ids.includes('goose') && ids.includes('openhands') && ids.includes('hermes'));
}));
