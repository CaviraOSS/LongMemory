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
 *  file  : src/cli/commands/connect.ts
 *  usage : wires LongMemory into an AI host by editing its MCP config
 */

import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import type { cli_command, cli_context } from '../context/cli_context.js';
import { command_flags, flag, has, positionals } from '../context/cli_context.js';
import { cli_error, exit_codes } from '../output/errors.js';
import { emit, section } from '../output/pretty.js';
import { panel } from '../output/panel.js';
import { connect_hosts, find_host, mcp_entry, type connect_host } from './connect/hosts.js';
import { write_host_config, type write_result } from './connect/write.js';

type scope = 'user' | 'project';

const scope_flag = (context: cli_context): scope | undefined => {
    const value = flag(context, 'scope')?.trim().toLowerCase();
    if (value === undefined) return undefined;
    if (value !== 'user' && value !== 'project') throw new cli_error('validation_error', '--scope must be user or project', exit_codes.validation);
    return value;
};

const choices_for = (host: connect_host, cwd: string): Array<{ scope: scope; path: string }> => {
    const choices: Array<{ scope: scope; path: string }> = [];
    if (host.user) choices.push({ scope: 'user', path: host.user });
    if (host.project) choices.push({ scope: 'project', path: resolve(cwd, host.project) });
    return choices;
};

const host_list = (context: cli_context, hosts: connect_host[]) => {
    const lines: string[] = [];
    for (const category of ['AI assistants', 'IDEs and editors', 'Automation and chat'] as const) {
        const members = hosts.filter((host) => host.category === category);
        if (!members.length) continue;
        lines.push(context.colors.title(category));
        members.forEach((host) => {
            const number = String(hosts.indexOf(host) + 1).padStart(2);
            lines.push(`  ${context.colors.info(number)} ${host.name}${host.kind === 'manual' ? context.colors.muted('  (prints the command to run)') : ''}`);
        });
    }
    return lines.join('\n');
};

const ask_host = async (context: cli_context, hosts: connect_host[]): Promise<connect_host> => {
    context.io.stdout(`${section(context, 'Connect a host', host_list(context, hosts))}\n`);
    const prompt = createInterface({ input: stdin, output: stdout });
    try {
        const answer = (await prompt.question(`${context.colors.info('❯')} Select your tool (number or name): `)).trim();
        const numbered = Number(answer);
        if (Number.isInteger(numbered) && numbered >= 1 && numbered <= hosts.length) return hosts[numbered - 1];
        const host = find_host(answer, hosts);
        if (!host) throw new cli_error('validation_error', `no host matches "${answer}"`, exit_codes.validation);
        return host;
    } finally { prompt.close(); }
};

async function choose_target(context: cli_context, host: connect_host): Promise<{ scope: scope; path: string; confirmed: boolean }> {
    const choices = choices_for(host, context.cwd);
    const wanted = scope_flag(context);
    if (wanted && !choices.some((choice) => choice.scope === wanted)) {
        throw new cli_error('validation_error', `${host.name} only supports the ${choices.map((choice) => choice.scope).join(' and ')} config`, exit_codes.validation);
    }
    let chosen = wanted ? choices.find((choice) => choice.scope === wanted) : has(context, 'yes') ? choices[0] : undefined;
    let confirmed = has(context, 'yes');
    if (!chosen) {
        if (choices.length === 1) chosen = choices[0];
        else if (!context.is_tty) {
            throw new cli_error('validation_error', `pass --scope user or --scope project for ${host.name}`, exit_codes.validation);
        } else {
            const prompt = createInterface({ input: stdin, output: stdout });
            try {
                const lines = choices.map((choice, index) => `  ${context.colors.info(index + 1)} ${choice.scope === 'user' ? 'This user, every project' : 'This project only'} ${context.colors.muted(choice.path)}`);
                const answer = (await prompt.question(`${section(context, 'Where to add it', lines.join('\n'))}\n${context.colors.info('❯')} Choose [1]: `)).trim();
                const index = answer ? Number(answer) - 1 : 0;
                chosen = choices[index];
                if (!chosen) throw new cli_error('validation_error', 'invalid choice', exit_codes.validation);
                const ok = (await prompt.question(`${context.colors.info('❯')} Add LongMemory to ${chosen.path}? [Y/n] `)).trim().toLowerCase();
                confirmed = ok === '' || ok === 'y' || ok === 'yes';
            } finally { prompt.close(); }
        }
    }
    return { ...chosen!, confirmed };
}

export const connect_command: cli_command = async (context) => {
    command_flags(context, ['scope', 'yes', 'print', 'list']);
    const hosts = connect_hosts();

    if (has(context, 'list')) {
        emit(context, {
            ok: true,
            hosts: hosts.map((host) => ({ id: host.id, name: host.name, category: host.category, automatic: host.kind !== 'manual' })),
        }, () => section(context, 'Connect a host', host_list(context, hosts)));
        return;
    }

    const requested = positionals(context).join(' ').trim();
    let host = requested ? find_host(requested, hosts) : undefined;
    if (requested && !host) {
        throw new cli_error('validation_error', `no host matches "${requested}". Run "longmemory connect --list" to see every host.`, exit_codes.validation);
    }
    if (!host) {
        if (!context.is_tty) throw new cli_error('validation_error', 'name a host, for example "longmemory connect cursor", or run with an interactive terminal', exit_codes.validation);
        host = await ask_host(context, hosts);
    }
    const selected = host;

    if (selected.kind === 'manual') {
        emit(context, { ok: true, host: { id: selected.id, name: selected.name }, automatic: false, command: selected.manual }, () => [
            panel('', context.colors, { title: `${selected.name}: one manual step`, kind: 'info', width: context.terminal_width, rows: [['Host', selected.name], ['How', selected.manual!]] }),
        ].join('\n'));
        return;
    }

    const target = await choose_target(context, selected);
    if (!target.confirmed) {
        emit(context, { ok: true, host: { id: selected.id, name: selected.name }, path: target.path, cancelled: true }, () => 'Cancelled. Nothing was changed.');
        return;
    }

    let result: write_result;
    if (has(context, 'print') || context.dry_run) {
        result = { path: target.path, changed: false, existed: false, snippet: {} };
        emit(context, { ok: true, host: { id: selected.id, name: selected.name }, scope: target.scope, path: result.path, written: false, snippet: mcp_entry }, () => [
            panel('', context.colors, { title: `Add this to ${selected.name}`, kind: 'info', width: context.terminal_width, rows: [['Config', target.path]] }),
            '', JSON.stringify({ mcpServers: { longmemory: mcp_entry } }, null, 2),
        ].join('\n'));
        return;
    }
    try {
        result = write_host_config(selected, target.path);
    } catch (error) {
        throw new cli_error('validation_error', error instanceof Error ? error.message : String(error), exit_codes.validation);
    }
    const action = !result.changed ? (result.existed ? 'already configured' : 'unchanged') : result.existed ? 'updated' : 'created';
    emit(context, {
        ok: true,
        host: { id: selected.id, name: selected.name },
        scope: target.scope,
        path: result.path,
        action,
        changed: result.changed,
        snippet: result.snippet,
    }, () => [
        panel('', context.colors, {
            title: result.changed ? `LongMemory connected to ${selected.name}` : `${selected.name} already had LongMemory`, kind: 'success', width: context.terminal_width, rows: [
                ['Host', selected.name],
                ['Scope', target.scope === 'user' ? 'all projects' : 'this project'],
                ['Config', result.path],
                ['Result', action],
            ],
        }),
        '', context.colors.muted(`Restart ${selected.name} to load the longmemory_* tools, then ask it to remember something.`),
    ].join('\n'));
};
