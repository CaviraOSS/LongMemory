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
*  file  : src/stores/sqlite/multi_process.test.ts
*  usage : verifies two OS processes can migrate and write one SQLite database concurrently
*/

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { SqliteStore } from './sqlite_store.js';
import { migrations } from './migrations.js';

const repo_root = fileURLToPath(new URL('../../../', import.meta.url));

const worker_source = (): string => `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createMemory } from ${JSON.stringify(pathToFileURL(join(repo_root, 'src/core/create_memory.ts')).href)};
import { SqliteStore } from ${JSON.stringify(pathToFileURL(join(repo_root, 'src/stores/sqlite/sqlite_store.ts')).href)};

const db_path = process.env.LM_DB_PATH;
const go_file = process.env.LM_GO_FILE;
const prefix = process.env.LM_PREFIX;
const count = Number(process.env.LM_COUNT ?? '12');
const base = 1_790_000_000_000;
writeFileSync(process.env.LM_READY_FILE, 'ready');
while (!existsSync(go_file)) await delay(2);

const memory = createMemory({ store: 'sqlite', db_path, user_id: 'u1', now: () => base });
const ids = [];
let reader = null;
try {
    for (let index = 0; index < count; index++) {
        const at = base + index;
        const result = await memory.ingest({
            id: prefix + ':' + index,
            user_id: 'u1',
            text: prefix + ' recorded deployment note ' + index + '.',
            at,
            observed_at: at,
            tags: [prefix],
        });
        ids.push(result.node.id);
        if (index === 0) {
            reader = new SqliteStore(db_path, {
                readonly: true, file_must_exist: true, startup_integrity_check: false,
                tenant_id: 'default', user_id: 'u1',
            });
        }
        if (reader) {
            const loaded = reader.load_node(result.node.id);
            if (!loaded || loaded.id !== result.node.id) throw new Error('reader missed ' + result.node.id);
            reader.load_nodes();
        }
        const explained = await memory.explain(result.node.id);
        if (!explained.node) throw new Error('explain missed ' + result.node.id);
    }
    const stats = await memory.getStats();
    process.stdout.write('__RESULT__' + JSON.stringify({ ids, nodes: stats.nodes }) + '\\n');
} finally {
    reader?.close();
    await memory.close();
}
`;

type worker_outcome = {
    code: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
};

const run_worker = (script: string, env: NodeJS.ProcessEnv): Promise<worker_outcome> => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script], {
        cwd: repo_root,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`worker timed out\n${stderr}`));
    }, 30_000);
    child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
    });
    child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stdout, stderr });
    });
});

const parse_result = (outcome: worker_outcome): { ids: string[]; nodes: number } => {
    assert.equal(outcome.code, 0, `worker exited with ${outcome.code}/${outcome.signal}\n${outcome.stderr}`);
    const line = outcome.stdout.split('\n').find((item) => item.startsWith('__RESULT__'));
    assert.ok(line, `worker did not report a result\n${outcome.stdout}\n${outcome.stderr}`);
    return JSON.parse(line.slice('__RESULT__'.length)) as { ids: string[]; nodes: number };
};

test('LM-67 two OS processes migrate, ingest, and read one SQLite database concurrently', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-multiprocess-'));
    const db_path = join(directory, 'memory.db');
    const go_file = join(directory, 'go');
    const script = join(directory, 'worker.mjs');
    const count = 12;
    try {
        writeFileSync(script, worker_source());
        const run = (prefix: string) => run_worker(script, {
            LM_DB_PATH: db_path,
            LM_GO_FILE: go_file,
            LM_PREFIX: prefix,
            LM_READY_FILE: join(directory, `${prefix}.ready`),
            LM_COUNT: String(count),
        });
        const first = run('proc-a');
        const second = run('proc-b');
        const deadline = Date.now() + 15_000;
        while (!existsSync(join(directory, 'proc-a.ready')) || !existsSync(join(directory, 'proc-b.ready'))) {
            if (Date.now() > deadline) throw new Error('workers did not become ready');
            await delay(5);
        }
        writeFileSync(go_file, 'go');
        const [first_result, second_result] = await Promise.all([first, second]);
        const one = parse_result(first_result);
        const two = parse_result(second_result);
        assert.equal(one.ids.length, count);
        assert.equal(two.ids.length, count);
        const all_ids = [...one.ids, ...two.ids];
        assert.equal(new Set(all_ids).size, count * 2);

        const store = new SqliteStore(db_path, {
            readonly: true, file_must_exist: true, startup_integrity_check: true,
            tenant_id: 'default', user_id: 'u1',
        });
        try {
            assert.equal(store.startup_integrity_report.ok, true, JSON.stringify(store.startup_integrity_report.issues));
            assert.equal(store.startup_integrity_report.checked_nodes, count * 2);
            assert.equal(store.load_nodes().length, count * 2);
            for (const id of all_ids) assert.ok(store.load_node(id), `missing node ${id}`);
        } finally {
            store.close();
        }

        const raw = new Database(db_path, { readonly: true });
        try {
            const versions = (raw.prepare('SELECT version FROM migrations ORDER BY version').all() as Array<{ version: number }>)
                .map((row) => row.version);
            assert.deepEqual(versions, migrations().map((migration) => migration.version));
            const usage = raw.prepare(`SELECT memories FROM space_usage WHERE tenant_id=? AND user_id=?`)
                .get('default', 'u1') as { memories: number };
            assert.equal(usage.memories, count * 2);
            const node_count = raw.prepare(`SELECT count(*) AS count FROM hydro_nodes WHERE tenant_id=? AND user_id=?`)
                .get('default', 'u1') as { count: number };
            assert.equal(node_count.count, count * 2);
        } finally {
            raw.close();
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
