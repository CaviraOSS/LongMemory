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
 *  file  : src/cli/commands/timeline.test.ts
 *  usage : verifies the LongMemory timeline command
 */


import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run_cli_app } from '../cli_app.js';

test('timeline without a target lists the project history', async () => {
    const home = mkdtempSync(join(tmpdir(), 'longmemory-timeline-'));
    const run = async (args: string[]) => {
        const output: string[] = [];
        const io = { stdout: (value: string) => output.push(value), stderr: (value: string) => output.push(value), terminal: false };
        const code = await run_cli_app([...args, '--db', join(home, 'memory.db'), '--project', 'timeline-project', '--json'], { HOME: home, XDG_CONFIG_HOME: join(home, 'config') }, io);
        assert.equal(code, 0, output.join('\n'));
        return JSON.parse(output.join('\n'));
    };
    try {
        await run(['ingest', 'The database is PostgreSQL.']);
        for (const args of [['timeline'], ['timeline', 'timeline-project']]) {
            const result = await run(args);
            assert.deepEqual(result.entries.map((entry: { text: string }) => entry.text), ['The database is PostgreSQL.']);
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
