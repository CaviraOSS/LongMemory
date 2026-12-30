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
 *  file  : src/cli/commands/connect/hosts.ts
 *  usage : names the hosts `longmemory connect` can write MCP config for
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

export type connect_kind = 'mcpServers' | 'vscode' | 'zed' | 'amp' | 'crush' | 'goose' | 'openhands' | 'manual';

export type connect_host = {
    id: string;
    name: string;
    category: 'AI assistants' | 'IDEs and editors' | 'Automation and chat';
    kind: connect_kind;
    /** Config file for every project, under the user's home. */
    user?: string;
    /** Config file for this project only, relative to its root. */
    project?: string;
    /** What to run or where to click when the host has no config file we write. */
    manual?: string;
};

export const mcp_entry = { command: 'npx', args: ['-y', 'longmemory@latest', 'mcp', '--project', 'current'] };

const home = (...parts: string[]) => join(homedir(), ...parts);

const claude_desktop_config = () => {
    if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    if (process.platform === 'win32') return join(process.env.APPDATA ?? home('AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
    return home('.config', 'Claude', 'claude_desktop_config.json');
};

const zed_settings = () => process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Zed', 'settings.json')
    : process.platform === 'win32' ? join(process.env.APPDATA ?? home('AppData', 'Roaming'), 'Zed', 'settings.json') : home('.config', 'zed', 'settings.json');

const npx_install = 'npx -y longmemory@latest mcp --project current';

export const connect_hosts = (): connect_host[] => [
    { id: 'claude-code', name: 'Claude Code', category: 'AI assistants', kind: 'manual', manual: `claude mcp add longmemory -- ${npx_install}` },
    { id: 'claude-desktop', name: 'Claude Desktop', category: 'AI assistants', kind: 'mcpServers', user: claude_desktop_config() },
    { id: 'codex', name: 'Codex CLI', category: 'AI assistants', kind: 'manual', manual: `codex mcp add longmemory -- ${npx_install}` },
    { id: 'gemini-cli', name: 'Gemini CLI', category: 'AI assistants', kind: 'manual', manual: `gemini mcp add longmemory npx -y longmemory@latest mcp --project current` },
    { id: 'copilot-cli', name: 'GitHub Copilot CLI', category: 'AI assistants', kind: 'mcpServers', user: home('.copilot', 'mcp-config.json') },
    { id: 'hermes', name: 'Hermes Agent', category: 'AI assistants', kind: 'manual', manual: 'hermes mcp add longmemory --command npx --args -y longmemory@latest mcp --project current' },
    { id: 'goose', name: 'Goose', category: 'AI assistants', kind: 'goose', user: home('.config', 'goose', 'config.yaml') },
    { id: 'amazon-q', name: 'Amazon Q Developer CLI', category: 'AI assistants', kind: 'mcpServers', user: home('.aws', 'amazonq', 'mcp.json'), project: '.amazonq/mcp.json' },
    { id: 'opencode', name: 'OpenCode', category: 'AI assistants', kind: 'manual', manual: 'Add the plugin path from integrations/opencode-longmemory to opencode.jsonc' },
    { id: 'command-code', name: 'Command Code', category: 'AI assistants', kind: 'manual', manual: `cmd mcp add longmemory -- ${npx_install}` },
    { id: 'cursor', name: 'Cursor', category: 'IDEs and editors', kind: 'mcpServers', user: home('.cursor', 'mcp.json'), project: '.cursor/mcp.json' },
    { id: 'windsurf', name: 'Windsurf', category: 'IDEs and editors', kind: 'mcpServers', user: home('.codeium', 'windsurf', 'mcp_config.json') },
    { id: 'vscode', name: 'VS Code / Copilot', category: 'IDEs and editors', kind: 'vscode', project: '.vscode/mcp.json' },
    { id: 'zed', name: 'Zed', category: 'IDEs and editors', kind: 'zed', user: zed_settings(), project: '.zed/settings.json' },
    { id: 'kiro', name: 'Kiro', category: 'IDEs and editors', kind: 'mcpServers', user: home('.kiro', 'settings', 'mcp.json'), project: '.kiro/settings/mcp.json' },
    { id: 'trae', name: 'Trae', category: 'IDEs and editors', kind: 'mcpServers', project: '.trae/mcp.json' },
    { id: 'roo', name: 'Roo Code', category: 'IDEs and editors', kind: 'mcpServers', user: home('.roo', 'mcp.json') },
    { id: 'qoder', name: 'Qoder', category: 'IDEs and editors', kind: 'mcpServers', user: home('.qoder', 'settings.json'), project: '.qoder/settings.json' },
    { id: 'warp', name: 'Warp', category: 'IDEs and editors', kind: 'mcpServers', user: home('.warp', '.mcp.json'), project: '.warp/.mcp.json' },
    { id: 'junie', name: 'JetBrains Junie', category: 'IDEs and editors', kind: 'mcpServers', user: home('.junie', 'mcp', 'mcp.json'), project: '.junie/mcp/mcp.json' },
    { id: 'droid', name: 'Droid (Factory)', category: 'IDEs and editors', kind: 'mcpServers', user: home('.factory', 'mcp.json'), project: '.factory/mcp.json' },
    { id: 'amp', name: 'Amp (Sourcegraph)', category: 'IDEs and editors', kind: 'amp', user: home('.config', 'amp', 'settings.json'), project: '.amp/settings.json' },
    { id: 'crush', name: 'Crush (Charm)', category: 'IDEs and editors', kind: 'crush', user: home('.config', 'crush', 'crush.json'), project: 'crush.json' },
    { id: 'firebase-studio', name: 'Firebase Studio', category: 'IDEs and editors', kind: 'mcpServers', project: '.idx/mcp.json' },
    { id: 'cline', name: 'Cline', category: 'IDEs and editors', kind: 'mcpServers', user: home('.cline', 'mcp.json') },
    { id: 'openhands', name: 'OpenHands', category: 'Automation and chat', kind: 'openhands', user: home('.openhands', 'config.toml') },
];

export const find_host = (query: string, hosts: connect_host[] = connect_hosts()): connect_host | undefined => {
    const clean = query.trim().toLowerCase();
    return hosts.find((host) => host.id === clean)
        ?? hosts.find((host) => host.name.toLowerCase() === clean)
        ?? hosts.find((host) => host.id.replace(/-/g, '') === clean.replace(/[^a-z0-9]/g, ''))
        ?? hosts.find((host) => host.name.toLowerCase().includes(clean) && clean.length > 2)
        ?? hosts.find((host) => host.id.includes(clean) && clean.length > 2);
};
