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
 *  file  : src/cli/porter/adapters/claude_code.test.ts
 *  usage : verifies the LongMemory Claude Code session adapter
 */


import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../../cli_app.js';
import { claude_code_adapter } from './claude_code.js';

const session_id = '11111111-2222-4333-8444-555555555555';

const transcript = (turns: Array<[role: string, text: string, sidechain?: boolean]>) => turns.map(([role, text, sidechain], index) => JSON.stringify({
    type: role, isSidechain: sidechain ?? false, sessionId: session_id, cwd: '/work/demo',
    timestamp: new Date(Date.UTC(2026, 2, 1, 10, index)).toISOString(), message: { role, content: [{ type: 'text', text }] },
})).join('\n');

const with_projects = async (operation: (home: string, project: string) => Promise<void> | void) => {
    const home = mkdtempSync(join(tmpdir(), 'longmemory-claude-code-'));
    const project = join(home, '.claude', 'projects', '-work-demo');
    mkdirSync(join(project, session_id, 'subagents'), { recursive: true });
    try { await operation(home, project); }
    finally { rmSync(home, { recursive: true, force: true }); }
};

test('port keeps the conversation when the session also ran a subagent', () => with_projects(async (home, project) => {
    const main = join(project, `${session_id}.jsonl`);
    writeFileSync(main, transcript([['user', 'Use Postgres for the billing service.'], ['assistant', 'Billing will use Postgres.']]));
    writeFileSync(join(project, session_id, 'subagents', 'agent-a1b2c3.jsonl'), transcript([['user', 'List the retry helpers.', true], ['assistant', 'Found retry.ts.', true]]));
    const run = async (args: string[]) => {
        const output: string[] = [];
        const io = { stdout: (value: string) => output.push(value), stderr: (value: string) => output.push(value), terminal: false };
        const code = await run_cli_app([...args, '--db', join(home, 'memory.db'), '--project', 'demo', '--json'], { HOME: home, XDG_CONFIG_HOME: join(home, 'config') }, io);
        assert.equal(code, 0, output.join('\n'));
        return JSON.parse(output.join('\n'));
    };
    const port = ['port', '--from', 'claude-code', '--to', 'longmemory', '--all'];
    assert.deepEqual((await run(port)).counts, { created: 1, updated: 0, skipped: 0, errors: 0 });
    assert.deepEqual((await run(port)).counts, { created: 0, updated: 0, skipped: 1, errors: 0 });
    const { assets } = await run(['asset', 'list']);
    assert.deepEqual(assets.map((asset: { source_ref: string }) => asset.source_ref), [main]);
}));

test('subagent turns inside a session transcript are not part of the conversation', () => with_projects(async (_home, project) => {
    const path = join(project, `${session_id}.jsonl`);
    writeFileSync(path, transcript([['user', 'Use Postgres.'], ['user', 'List the retry helpers.', true], ['assistant', 'Found retry.ts.', true], ['assistant', 'Billing will use Postgres.']]));
    const session = await claude_code_adapter.parse({ harness: 'claude-code', source_session_id: session_id, source_path: path, title: '', cwd: '' });
    assert.deepEqual(session.turns.map((turn) => turn.text), ['Use Postgres.', 'Billing will use Postgres.']);
}));
