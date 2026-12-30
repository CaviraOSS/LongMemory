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
 *  file  : src/cli/commands/connect/write.ts
 *  usage : writes the LongMemory MCP server into a host's config file
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseDocument } from 'yaml';
import { mcp_entry, type connect_host } from './hosts.js';

export type write_result = { path: string; changed: boolean; existed: boolean; snippet: Record<string, unknown> };

const fail = (path: string, error: unknown): never => {
    throw new Error(`could not update ${path}: ${error instanceof Error ? error.message : String(error)}. Add this entry by hand instead: ${JSON.stringify(mcp_entry)}`);
};

const json_container: Record<string, string> = {
    mcpServers: 'mcpServers', vscode: 'servers', zed: 'context_servers', amp: 'amp.mcpServers', crush: 'mcp',
};

const entry_for = (kind: connect_host['kind']): Record<string, unknown> => {
    if (kind === 'vscode') return { type: 'stdio', ...mcp_entry };
    if (kind === 'zed') return { ...mcp_entry, env: {} };
    return { ...mcp_entry };
};

function merge_json(host: connect_host, path: string, existed: boolean): write_result {
    const container = json_container[host.kind];
    const entry = entry_for(host.kind);
    let data: Record<string, unknown> = {};
    if (existed) {
        try { data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch (error) { fail(path, error); }
        if (!data || typeof data !== 'object' || Array.isArray(data)) fail(path, new Error('not a JSON object'));
    }
    const root = data as Record<string, unknown>;
    const bucket = (root[container] && typeof root[container] === 'object' && !Array.isArray(root[container]) ? root[container] : {}) as Record<string, unknown>;
    const current = bucket.longmemory;
    if (JSON.stringify(current) === JSON.stringify(entry)) return { path, changed: false, existed, snippet: { [container]: { longmemory: entry } } };
    bucket.longmemory = entry;
    root[container] = bucket;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(root, null, 4)}\n`);
    return { path, changed: true, existed, snippet: { [container]: { longmemory: entry } } };
}

function merge_goose(path: string, existed: boolean): write_result {
    const entry = { name: 'longmemory', type: 'stdio', cmd: 'npx', args: mcp_entry.args, enabled: true };
    const text = existed ? readFileSync(path, 'utf8') : '';
    const document = parseDocument(text);
    if (document.errors.length) fail(path, document.errors[0]);
    const current = document.getIn(['extensions', 'longmemory']);
    if (JSON.stringify(current) === JSON.stringify(entry)) return { path, changed: false, existed, snippet: { extensions: { longmemory: entry } } };
    document.setIn(['extensions', 'longmemory'], document.createNode(entry));
    // New and edited maps default to flow style; keep the file in readable block YAML.
    for (const path_to_node of [['extensions'], ['extensions', 'longmemory']]) {
        const node = document.getIn(path_to_node, true) as { flow?: boolean } | undefined;
        if (node && typeof node === 'object' && 'flow' in node) node.flow = false;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, document.toString());
    return { path, changed: true, existed, snippet: { extensions: { longmemory: entry } } };
}

const openhands_line = `    { name = "longmemory", command = "npx", args = ["-y", "longmemory@latest", "mcp", "--project", "current"] },\n`;

function merge_openhands(path: string, existed: boolean): write_result {
    const snippet = { mcp: { stdio_servers: [{ name: 'longmemory', command: 'npx', args: mcp_entry.args }] } };
    let text = existed ? readFileSync(path, 'utf8') : '';
    if (text.includes('name = "longmemory"')) return { path, changed: false, existed, snippet };
    if (!text.includes('[mcp]')) {
        const separator = text && !text.endsWith('\n') ? '\n' : '';
        text = `${text}${separator}\n[mcp]\nstdio_servers = [\n${openhands_line}]\n`;
    } else {
        const header = text.indexOf('[mcp]');
        const start = text.indexOf('stdio_servers', header);
        if (start < 0) {
            const end_of_header = text.indexOf('\n', header) + 1;
            text = `${text.slice(0, end_of_header)}stdio_servers = [\n${openhands_line}]\n${text.slice(end_of_header)}`;
        } else {
            const open = text.indexOf('[', start);
            let depth = 0;
            let close = -1;
            for (let index = open; index < text.length; index++) {
                if (text[index] === '[') depth++;
                else if (text[index] === ']' && --depth === 0) { close = index; break; }
            }
            if (close < 0) fail(path, new Error('unterminated stdio_servers array'));
            const trimmed = text.slice(0, close).trimEnd();
            const needs_comma = !trimmed.endsWith('[') && !trimmed.endsWith(',');
            text = `${trimmed}${needs_comma ? ',' : ''}\n${openhands_line}${text.slice(close)}`;
        }
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return { path, changed: true, existed, snippet };
}

export function write_host_config(host: connect_host, path: string): write_result {
    const existed = existsSync(path);
    if (host.kind === 'goose') return merge_goose(path, existed);
    if (host.kind === 'openhands') return merge_openhands(path, existed);
    return merge_json(host, path, existed);
}
