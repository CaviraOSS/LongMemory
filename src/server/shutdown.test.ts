/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/server/shutdown.test.ts
*  usage : checks that a stop signal closes the store before the process exits
*/

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const free_port = async (): Promise<number> => {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address() as { port: number };
    probe.close();
    await once(probe, 'close');
    return port;
};

const pending_operations = (db_path: string): number => {
    const db = new Database(db_path, { readonly: true });
    try {
        return (db.prepare('SELECT count(*) AS n FROM sketch_operations').get() as { n: number }).n;
    } finally {
        db.close();
    }
};

// Starts the server entry point on a new database in directory; extra_imports load before it.
const start_server = async (directory: string, extra_imports: string[] = []) => {
    const db_path = join(directory, 'memory.db');
    const port = await free_port();
    const child = spawn(process.execPath, ['--import', 'tsx', ...extra_imports, 'src/server/index.ts'], {
        env: { ...process.env, LONGMEMORY_DB_PATH: db_path, LONGMEMORY_PORT: String(port), LONGMEMORY_HOST: '127.0.0.1', LONGMEMORY_API_KEY: 'test-key' },
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    const listening = new Promise<void>((resolve) => child.stdout!.on('data', (chunk: Buffer) => { if (chunk.toString().includes('listening')) resolve(); }));
    return { child, db_path, port, listening };
};

const ingest_one = async (port: number) => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'test-key' },
        body: JSON.stringify({ text: 'The deploy window opens on Tuesday.' }),
    });
    assert.equal(response.status, 201);
};

test('SIGTERM closes the store, so the sketch operation log is compacted', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shutdown-'));
    const { child, db_path, port, listening } = await start_server(directory);
    try {
        await listening;
        await ingest_one(port);
        assert.ok(pending_operations(db_path) > 0, 'an ingest must log sketch operations');

        child.kill('SIGTERM');
        const [code] = await once(child, 'exit');
        assert.equal(code, 0, 'the server must exit cleanly on SIGTERM');
        assert.equal(pending_operations(db_path), 0, 'closing the store compacts the sketch log into the snapshot');
    } finally {
        child.kill('SIGKILL');
        rmSync(directory, { recursive: true, force: true });
    }
});

test('SIGTERM closes the store and exits even while other work keeps the process busy', async () => {
    // A pending timer stands in for work still under way at shutdown, such as an embedding request
    // waiting out a provider's Retry-After: the server must close the store and exit anyway.
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shutdown-busy-'));
    const busy = join(directory, 'busy.mjs');
    writeFileSync(busy, 'setTimeout(() => {}, 60_000);\n');
    const { child, db_path, port, listening } = await start_server(directory, ['--import', pathToFileURL(busy).href]);
    try {
        await listening;
        await ingest_one(port);

        child.kill('SIGTERM');
        const outcome = await Promise.race([once(child, 'exit').then(([code]) => code), delay(10_000).then(() => 'still running after 10 s')]);
        assert.equal(outcome, 0, 'the server must close the store and exit on SIGTERM, not wait for pending work');
        assert.equal(pending_operations(db_path), 0, 'the store was closed, and its sketch log compacted, before the exit');
    } finally {
        child.kill('SIGKILL');
        rmSync(directory, { recursive: true, force: true });
    }
});
