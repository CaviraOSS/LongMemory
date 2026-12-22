/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/server/shutdown.test.ts
*  usage : checks that a stop signal closes the store before the process exits
*/

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const pending_operations = (db_path: string): number => {
    const db = new Database(db_path, { readonly: true });
    try {
        return (db.prepare('SELECT count(*) AS n FROM sketch_operations').get() as { n: number }).n;
    } finally {
        db.close();
    }
};

// Reports the port the server actually bound when LONGMEMORY_PORT=0, so the test never probes a
// port before spawning and cannot lose it to a race.
const port_reporter = `
import { Server } from 'node:net';
const original = Server.prototype.listen;
Server.prototype.listen = function (...args) {
    const result = original.apply(this, args);
    this.once('listening', () => {
        const address = this.address();
        if (address && typeof address === 'object') console.log(\`__LONGMEMORY_LISTENING__ \${address.port}\`);
    });
    return result;
};
`;

type server_handle = {
    child: ReturnType<typeof spawn>;
    db_path: string;
    listening: Promise<number>;
    exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
    stderr: () => string;
};

// Starts the server entry point on a new database in directory; extra_imports load before it.
const start_server = async (directory: string, extra_imports: string[] = []): Promise<server_handle> => {
    const db_path = join(directory, 'memory.db');
    const reporter = join(directory, 'report_port.mjs');
    writeFileSync(reporter, port_reporter);
    const child = spawn(process.execPath, ['--import', 'tsx', '--import', pathToFileURL(reporter).href, ...extra_imports, 'src/server/index.ts'], {
        env: { ...process.env, LONGMEMORY_DB_PATH: db_path, LONGMEMORY_PORT: '0', LONGMEMORY_HOST: '127.0.0.1', LONGMEMORY_API_KEY: 'test-key' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8000); });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
    });

    const listening = new Promise<number>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error, port?: number) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            child.stdout!.off('data', on_data);
            child.off('error', on_error);
            child.off('exit', on_exit);
            if (error) reject(error);
            else resolve(port!);
        };
        const on_data = () => {
            const match = stdout.match(/__LONGMEMORY_LISTENING__ (\d+)/);
            if (match) finish(undefined, Number(match[1]));
        };
        const on_error = (error: Error) => finish(new Error(`server failed to spawn: ${error.message}`));
        const on_exit = (code: number | null, signal: NodeJS.Signals | null) => finish(new Error(
            `server exited before listening (code=${code}, signal=${signal})${stderr ? `\n${stderr}` : ''}`,
        ));
        const timer = setTimeout(() => finish(new Error(`timed out waiting for server to listen${stderr ? `\n${stderr}` : ''}`)), 15_000);
        child.stdout!.on('data', on_data);
        child.once('error', on_error);
        child.once('exit', on_exit);
        on_data();
    });

    return { child, db_path, listening, exited, stderr: () => stderr };
};

const ingest_one = async (port: number) => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'test-key' },
        body: JSON.stringify({ text: 'The deploy window opens on Tuesday.' }),
        signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 201);
};

const stop = async (server: server_handle, timeout_ms = 10_000) => {
    server.child.kill('SIGTERM');
    const outcome = await Promise.race([server.exited, delay(timeout_ms).then(() => null)]);
    assert.ok(outcome, `the server must exit within ${timeout_ms} ms${server.stderr() ? `\n${server.stderr()}` : ''}`);
    return outcome;
};

const cleanup = async (server: server_handle | null, directory: string) => {
    if (server && server.child.exitCode === null && server.child.signalCode === null) {
        server.child.kill('SIGKILL');
        await Promise.race([server.exited, delay(5_000)]);
    }
    if (server) rmSync(directory, { recursive: true, force: true });
};

test('SIGTERM closes the store, so the sketch operation log is compacted', { timeout: 30_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shutdown-'));
    let server: server_handle | null = null;
    try {
        server = await start_server(directory);
        const port = await server.listening;
        await ingest_one(port);
        assert.ok(pending_operations(server.db_path) > 0, 'an ingest must log sketch operations');

        const outcome = await stop(server);
        assert.equal(outcome.code, 0, `the server must exit cleanly on SIGTERM\n${server.stderr()}`);
        assert.equal(pending_operations(server.db_path), 0, 'closing the store compacts the sketch log into the snapshot');
    } finally {
        await cleanup(server, directory);
    }
});

test('SIGTERM closes the store and exits even while other work keeps the process busy', { timeout: 30_000 }, async () => {
    // A pending timer stands in for work still under way at shutdown, such as an embedding request
    // waiting out a provider's Retry-After: the server must close the store and exit anyway.
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-shutdown-busy-'));
    let server: server_handle | null = null;
    try {
        const busy = join(directory, 'busy.mjs');
        writeFileSync(busy, 'setTimeout(() => {}, 60_000);\n');
        server = await start_server(directory, ['--import', pathToFileURL(busy).href]);
        const port = await server.listening;
        await ingest_one(port);

        const outcome = await stop(server);
        assert.equal(outcome.code, 0, `the server must close the store and exit on SIGTERM, not wait for pending work\n${server.stderr()}`);
        assert.equal(pending_operations(server.db_path), 0, 'the store was closed, and its sketch log compacted, before the exit');
    } finally {
        await cleanup(server, directory);
    }
});
