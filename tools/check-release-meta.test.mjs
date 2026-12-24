import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validate_release_meta } from './check-release-meta.mjs';

const TOOLS = ['longmemory_recall', 'longmemory_ingest'];

const write = (root, path, content) => {
    const full = join(root, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
};

const fixture = (overrides = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'longmemory-release-meta-'));
    const version = overrides.version ?? '2.1.5.1';
    const manifests = overrides.manifests ?? [
        'dashboard/package.json',
        'apps/vscode-extension/package.json',
        'integrations/n8n-nodes-longmemory/package.json',
        'integrations/opencode-longmemory/package.json',
        'integrations/kilo-longmemory/package.json',
        'integrations/claude-code-longmemory/.claude-plugin/plugin.json',
        'integrations/longmemory-agent-plugin/plugin.json',
        'integrations/antigravity-longmemory/plugin.json',
        'integrations/codex-longmemory/.codex-plugin/plugin.json',
        'integrations/gemini-cli-longmemory/gemini-extension.json',
    ];
    write(root, 'package.json', JSON.stringify({ name: 'longmemory', version }));
    for (const path of manifests) {
        const manifest_version = overrides.manifest_versions?.[path] ?? version;
        write(root, path, JSON.stringify({ name: 'test', version: manifest_version }));
    }
    const lock_version = overrides.lock_version ?? version;
    write(root, 'dashboard/package-lock.json', JSON.stringify({ version: lock_version, packages: { '': { version: lock_version } } }));
    write(root, 'packages/longmemory-py/pyproject.toml', `[project]\nname = "longmemory-sdk"\nversion = "${overrides.python_version ?? version}"\n`);
    write(root, 'packages/longmemory-py/src/longmemory/__init__.py', `__version__ = "${overrides.python_init_version ?? version}"\n`);
    write(root, 'packages/longmemory-py/src/longmemory/client.py', `"User-Agent": "longmemory-sdk/${overrides.python_client_version ?? version}"\n`);
    const tools = overrides.tools ?? TOOLS;
    write(root, 'src/mcp/security/tool_allowlist.ts', `export const mcp_tool_names = [\n${tools.map((name) => `    '${name}',`).join('\n')}\n] as const;\n`);
    write(root, 'src/mcp/mcp_server.ts', `export const mcp_server_version = '${overrides.server_version ?? version}';\nconst tools = {\n${tools.map((name) => `    ${name}: register,`).join('\n')}\n} as const;\n`);
    write(root, 'ARCHITECTURE.md', `- \`src/mcp\`: ${overrides.architecture_count ?? tools.length} governed tools, resources, prompts, and transports.\n`);
    const documented = overrides.documented_tools ?? tools;
    write(root, 'docs/mcp.md', `## Tools\n\n${documented.map((name) => `- \`${name}\``).join('\n')}\n\n## Resources\n`);
    return root;
};

const with_fixture = (overrides, run) => {
    const root = fixture(overrides);
    try {
        run(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
};

test('a consistent fixture passes', () => with_fixture({}, (root) => {
    assert.deepEqual(validate_release_meta({ repo_root: root }), []);
}));

test('manifest, lockfile and Python version drift is reported', () => with_fixture({
    manifest_versions: { 'apps/vscode-extension/package.json': '2.1.0' },
    lock_version: '1.2.0',
    python_version: '1.0.0',
    python_init_version: '1.0.0',
    python_client_version: '1.0.0',
}, (root) => {
    const errors = validate_release_meta({ repo_root: root });
    assert.ok(errors.some((error) => error.includes('apps/vscode-extension/package.json version "2.1.0"')));
    assert.ok(errors.some((error) => error.includes('dashboard/package-lock.json version "1.2.0"')));
    assert.ok(errors.some((error) => error.includes('Python SDK') && error.includes('"1.0.0"')));
}));

test('MCP server version drift and tool inventory mismatches are reported', () => with_fixture({
    server_version: '0.0.0-phase.27',
    tools: ['longmemory_recall', 'longmemory_ingest', 'longmemory_explain'],
    documented_tools: ['longmemory_recall', 'longmemory_ingest'],
    architecture_count: 2,
}, (root) => {
    const errors = validate_release_meta({ repo_root: root });
    assert.ok(errors.some((error) => error.includes('mcp_server_version "0.0.0-phase.27"')));
    assert.ok(errors.some((error) => error.includes('ARCHITECTURE.md states 2 governed tools but 3 are registered')));
    assert.ok(errors.some((error) => error.includes('docs/mcp.md is missing tools: longmemory_explain')));
}));

test('missing manifests are reported instead of throwing', () => with_fixture({
    manifests: ['dashboard/package.json'],
}, (root) => {
    const errors = validate_release_meta({ repo_root: root });
    assert.ok(errors.some((error) => error.includes('apps/vscode-extension/package.json is missing')));
}));
