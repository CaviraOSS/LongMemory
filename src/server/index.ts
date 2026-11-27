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
 *  file  : src/server/index.ts
 *  usage : implements the LongMemory index component
 */


import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { create_long_memory_app } from './app.js';
import { load_server_config } from './config.js';

export * from './app.js';
export * from './config.js';

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const config = load_server_config();
    const app = create_long_memory_app({ config });
    let closing: Promise<void> | undefined;
    const close_app = () => (closing ??= app.close());
    const server = createServer(app.handler).listen(config.port, config.host, () => {
        console.log(`longmemory server listening on http://${config.host}:${config.port}`);
    });
    server.on('close', () => void close_app());
    // A stop signal closes the server and the memory engine, which compacts the sketch operation
    // log, then exits: a request still waiting out an embedding retry must not keep the process
    // alive, and without the handler the signal would end the process before the store is closed.
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        process.once(signal, () => {
            server.close();
            server.closeAllConnections();
            close_app().then(() => process.exit(0), (error: unknown) => {
                console.error(error);
                process.exit(1);
            });
        });
    }
}
