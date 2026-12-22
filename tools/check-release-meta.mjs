/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                     /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : tools/check-release-meta.mjs
*  usage : validates version, MCP tool inventory and docs consistency
*/

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { is_direct_execution } from './script-entry.mjs';

const same_version_manifests = [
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

const read = (repo_root, relative_path) => readFileSync(join(repo_root, relative_path), 'utf8');

const parse_json = (repo_root, relative_path, errors) => {
    const full_path = join(repo_root, relative_path);
    if (!existsSync(full_path)) {
        errors.push(`${relative_path} is missing`);
        return null;
    }
    try {
        return JSON.parse(read(repo_root, relative_path));
    } catch (error) {
        errors.push(`${relative_path} is not valid JSON: ${error.message}`);
        return null;
    }
};

const parse_mcp_tools = (repo_root, errors) => {
    const allowlist_path = 'src/mcp/security/tool_allowlist.ts';
    const server_path = 'src/mcp/mcp_server.ts';
    if (!existsSync(join(repo_root, allowlist_path)) || !existsSync(join(repo_root, server_path))) {
        errors.push('MCP tool source files are missing');
        return [];
    }
    const allowlist_source = read(repo_root, allowlist_path);
    const server_source = read(repo_root, server_path);

    const allowlist_block = /export const mcp_tool_names = \[([\s\S]*?)\] as const;/.exec(allowlist_source)?.[1];
    if (!allowlist_block) {
        errors.push(`${allowlist_path} does not declare mcp_tool_names`);
        return [];
    }
    const allowlist = [...allowlist_block.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    if (!allowlist.length) errors.push(`${allowlist_path} lists no tools`);
    if (new Set(allowlist).size !== allowlist.length) errors.push(`${allowlist_path} contains duplicate tool names`);

    const server_block = /const tools = \{([\s\S]*?)\} as const;/.exec(server_source)?.[1];
    if (!server_block) {
        errors.push(`${server_path} does not declare the tools map`);
        return allowlist;
    }
    const registered = [...server_block.matchAll(/^\s*([a-z0-9_]+)\s*:/gm)].map((match) => match[1]);
    const missing_from_server = allowlist.filter((name) => !registered.includes(name));
    const missing_from_allowlist = registered.filter((name) => !allowlist.includes(name));
    if (missing_from_server.length) errors.push(`${server_path} is missing tools: ${missing_from_server.join(', ')}`);
    if (missing_from_allowlist.length) errors.push(`${allowlist_path} is missing tools: ${missing_from_allowlist.join(', ')}`);

    const version = /export const mcp_server_version = '([^']+)'/.exec(server_source)?.[1];
    if (!version) errors.push(`${server_path} does not declare mcp_server_version`);
    return { allowlist, server_version: version };
};

const parse_python_versions = (repo_root, errors) => {
    const pyproject_path = 'packages/longmemory-py/pyproject.toml';
    const init_path = 'packages/longmemory-py/src/longmemory/__init__.py';
    const client_path = 'packages/longmemory-py/src/longmemory/client.py';
    for (const path of [pyproject_path, init_path, client_path]) {
        if (!existsSync(join(repo_root, path))) {
            errors.push(`${path} is missing`);
            return null;
        }
    }
    const pyproject = read(repo_root, pyproject_path);
    const project_block = /\[project\]([\s\S]*?)(?:\n\[|$)/.exec(pyproject)?.[1] ?? '';
    const project_version = /^version\s*=\s*"([^"]+)"/m.exec(project_block)?.[1];
    const init_version = /__version__\s*=\s*"([^"]+)"/.exec(read(repo_root, init_path))?.[1];
    const user_agent_version = /longmemory-sdk\/([0-9A-Za-z.+-]+)/.exec(read(repo_root, client_path))?.[1];
    if (!project_version) errors.push(`${pyproject_path} is missing [project].version`);
    if (!init_version) errors.push(`${init_path} is missing __version__`);
    if (!user_agent_version) errors.push(`${client_path} is missing the longmemory-sdk User-Agent version`);
    return { project_version, init_version, user_agent_version };
};

export function validate_release_meta({ repo_root }) {
    const errors = [];
    const root_package = parse_json(repo_root, 'package.json', errors);
    const version = root_package?.version;
    if (!version) {
        errors.push('package.json is missing "version"');
        return errors;
    }

    for (const relative_path of same_version_manifests) {
        const manifest = parse_json(repo_root, relative_path, errors);
        if (manifest && manifest.version !== version) {
            errors.push(`${relative_path} version "${manifest.version}" does not match root version "${version}"`);
        }
    }

    const lock = parse_json(repo_root, 'dashboard/package-lock.json', errors);
    if (lock) {
        if (lock.version !== version) errors.push(`dashboard/package-lock.json version "${lock.version}" does not match root version "${version}"`);
        const root_lock_version = lock.packages?.['']?.version;
        if (root_lock_version !== version) errors.push(`dashboard/package-lock.json root package version "${root_lock_version}" does not match root version "${version}"`);
    }

    const python = parse_python_versions(repo_root, errors);
    if (python) {
        for (const [label, value] of [
            ['pyproject.toml [project].version', python.project_version],
            ['__init__.py __version__', python.init_version],
            ['client.py User-Agent version', python.user_agent_version],
        ]) {
            if (value && value !== version) errors.push(`Python SDK ${label} "${value}" does not match root version "${version}"`);
        }
    }

    const mcp = parse_mcp_tools(repo_root, errors);
    if (Array.isArray(mcp)) {
        return errors;
    }
    if (mcp.server_version !== version) {
        errors.push(`src/mcp/mcp_server.ts mcp_server_version "${mcp.server_version}" does not match root version "${version}"`);
    }

    const tool_count = mcp.allowlist.length;
    const architecture_path = 'ARCHITECTURE.md';
    if (existsSync(join(repo_root, architecture_path))) {
        const match = /(\d+) governed tools/.exec(read(repo_root, architecture_path));
        if (!match) errors.push(`${architecture_path} does not state the governed tool count`);
        else if (Number(match[1]) !== tool_count) errors.push(`${architecture_path} states ${match[1]} governed tools but ${tool_count} are registered`);
    } else {
        errors.push(`${architecture_path} is missing`);
    }

    const mcp_docs_path = 'docs/mcp.md';
    if (existsSync(join(repo_root, mcp_docs_path))) {
        const docs = read(repo_root, mcp_docs_path);
        const tools_section = /## Tools\n([\s\S]*?)(?:\n## |$)/.exec(docs)?.[1] ?? '';
        const documented = [...tools_section.matchAll(/^- `(longmemory_[a-z0-9_]+)`/gm)].map((match) => match[1]);
        const missing_docs = mcp.allowlist.filter((name) => !documented.includes(name));
        const extra_docs = documented.filter((name) => !mcp.allowlist.includes(name));
        if (missing_docs.length) errors.push(`${mcp_docs_path} is missing tools: ${missing_docs.join(', ')}`);
        if (extra_docs.length) errors.push(`${mcp_docs_path} documents unknown tools: ${extra_docs.join(', ')}`);
    } else {
        errors.push(`${mcp_docs_path} is missing`);
    }

    return errors;
}

const main = () => {
    const repo_root = fileURLToPath(new URL('..', import.meta.url));
    const errors = validate_release_meta({ repo_root });
    if (errors.length) {
        console.error('release:meta failed:');
        for (const error of errors) console.error(`  - ${error}`);
        process.exit(1);
    }
    console.log('release:meta: package manifests, Python SDK, MCP version and tool inventory are consistent.');
};

if (is_direct_execution(import.meta.url)) main();
