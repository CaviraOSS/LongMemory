import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { connector_transport_error } from '../transports/base.js';
import { createMemory } from '../../core/create_memory.js';
import { sync_connector } from '../../core/connectors/connector_ingest.js';
import { document_transport } from './document_transport.js';
import { document_connector } from './document_connector.js';

const expect_code = async (action: () => Promise<unknown>, code: string) => {
    await assert.rejects(action, (error: unknown) => error instanceof connector_transport_error && error.code === code);
};

const with_layout = async (action: (base: string, root: string, outside: string) => Promise<void>) => {
    const base = mkdtempSync(join(tmpdir(), 'lm-doc-'));
    const root = join(base, 'root');
    const outside_dir = join(base, 'outside');
    mkdirSync(root);
    mkdirSync(outside_dir);
    const outside = join(outside_dir, 'secret.txt');
    writeFileSync(outside, 'outside secret');
    try {
        await action(base, root, outside);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
};

test('document transport rejects missing and non-directory roots with invalid_root', async () => {
    const base = mkdtempSync(join(tmpdir(), 'lm-doc-root-'));
    try {
        await expect_code(() => new document_transport({ root: join(base, 'missing') }).list(), 'invalid_root');
        const file = join(base, 'root.txt');
        writeFileSync(file, 'not a directory');
        await expect_code(() => new document_transport({ root: file }).list(), 'invalid_root');
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('document transport guards traversal, absolute, encoded, NUL and backslash paths', async () => {
    await with_layout(async (base, root, outside) => {
        writeFileSync(join(root, 'notes.txt'), 'safe');
        const transport = new document_transport({ root });
        const invalid = [
            '../outside/secret.txt', 'nested/../../outside/secret.txt', outside, '/etc/passwd', '%2e%2e%2foutside%2fsecret.txt',
            'dir%2fnotes.txt', 'dir%5cnotes.txt', 'a%00b', 'a\0b', '..\\outside\\secret.txt', 'C:\\outside\\secret.txt',
        ];
        for (const path of invalid) await expect_code(() => transport.fetch(path), 'path_escape');
        assert.equal((await transport.fetch('notes.txt')).text, 'safe');
        void base;
    });
});

test('document transport reports missing, non-file and oversized items', async () => {
    await with_layout(async (_base, root) => {
        writeFileSync(join(root, 'big.txt'), '12345');
        mkdirSync(join(root, 'folder'));
        const transport = new document_transport({ root, max_file_bytes: 4 });
        await expect_code(() => transport.fetch('missing.txt'), 'not_file');
        await expect_code(() => transport.fetch('folder'), 'not_file');
        await expect_code(() => transport.fetch('big.txt'), 'file_too_large');
    });
});

test('document transport does not follow symlinks and rejects symlink escapes', async () => {
    await with_layout(async (base, root, outside) => {
        writeFileSync(join(root, 'notes.txt'), 'inside');
        symlinkSync(join(root, 'notes.txt'), join(root, 'link.txt'));
        symlinkSync(outside, join(root, 'escape.txt'));
        symlinkSync(join(base, 'outside'), join(root, 'linkdir'));
        const transport = new document_transport({ root });
        assert.equal((await transport.fetch('notes.txt')).text, 'inside');
        await expect_code(() => transport.fetch('link.txt'), 'not_file');
        await expect_code(() => transport.fetch('escape.txt'), 'path_escape');
        await expect_code(() => transport.fetch('linkdir/secret.txt'), 'path_escape');
        const listed = await transport.list({});
        assert.deepEqual(listed.items.map((item) => item.id), ['notes.txt']);
    });
});

test('document transport paginates deterministically and honors cursors', async () => {
    await with_layout(async (_base, root) => {
        for (const name of ['e.txt', 'b.txt', 'd.txt', 'a.txt', 'c.txt']) writeFileSync(join(root, name), name);
        const transport = new document_transport({ root });
        const first = await transport.list({ limit: 2 });
        assert.deepEqual(first.items.map((item) => item.id), ['a.txt', 'b.txt']);
        assert.equal(first.next_cursor, '2');
        assert.equal(first.total, null);
        const second = await transport.list({ limit: 2, cursor: first.next_cursor });
        assert.deepEqual(second.items.map((item) => item.id), ['c.txt', 'd.txt']);
        assert.equal(second.next_cursor, '4');
        const third = await transport.list({ limit: 2, cursor: second.next_cursor });
        assert.deepEqual(third.items.map((item) => item.id), ['e.txt']);
        assert.equal(third.next_cursor, null);
        assert.equal(third.total, 5);
        for (const cursor of ['-1', 'abc', '2.5', 'Infinity']) await expect_code(() => transport.list({ cursor }), 'invalid_cursor');
    });
});

test('paged document sync visits every page before synthesizing deletions', async () => {
    await with_layout(async (_base, root) => {
        for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(root, name), name);
        const memory = createMemory({ store: 'memory' });
        const connector = new document_connector({ root });
        try {
            const initial = await sync_connector(connector, memory);
            assert.equal(initial.created, 3);
            const events: Array<[string, string]> = [];
            for await (const event of connector.sync({ mode: 'incremental', cursor: initial.cursor, limit: 1 })) {
                events.push([event.external_id, event.event]);
            }
            assert.deepEqual(events, [['a.txt', 'unchanged'], ['b.txt', 'unchanged'], ['c.txt', 'unchanged']]);
        } finally {
            await memory.close();
        }
    });
});

test('html documents leave out script and style source but keep code samples', async () => {
    await with_layout(async (_base, root) => {
        writeFileSync(join(root, 'guide.html'), `<!DOCTYPE html><html><head>
<style>body { color: red }</style><script>gtag('config', 'G-1')</script>
<script type="application/ld+json">{"@type":"Article"}</script></head>
<body><noscript>Enable JavaScript</noscript><h1>Setup</h1><p>Run the installer.</p>
<pre><code>&lt;script src="app.js"&gt;&lt;/script&gt;</code></pre></body></html>`);
        const document = await new document_transport({ root }).fetch('guide.html');
        assert.equal(document.text, '# Setup\n\nRun the installer.\n\n```\n<script src="app.js"></script>\n```');
    });
});

test('document transport forwards outbound and credential policy to extraction', async () => {
    await with_layout(async (_base, root) => {
        writeFileSync(join(root, 'clip.mp3'), 'audio-bytes');
        const seen: Array<string | null> = [];
        const fetcher = (async (_url: string | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            return Response.json({ text: 'transcribed clip', duration: 2 });
        }) as typeof fetch;
        const previous = process.env.OPENAI_API_KEY;
        process.env.OPENAI_API_KEY = 'env-key';
        try {
            const raw = new document_transport({ root, allow_env_credentials: false, fetch: fetcher, outbound: { resolve_hostname: async () => [{ address: '140.82.112.5', family: 4 }] } });
            await assert.rejects(() => raw.fetch('clip.mp3'), /requires OPENAI_API_KEY or openai_api_key/);
            const explicit = new document_transport({ root, allow_env_credentials: false, openai_api_key: 'configured', fetch: fetcher, outbound: { resolve_hostname: async () => [{ address: '140.82.112.5', family: 4 }] } });
            assert.equal((await explicit.fetch('clip.mp3')).text, 'transcribed clip');
            assert.equal(seen.at(-1), 'Bearer configured');
            const connected = new document_transport({ root, allow_env_credentials: false, fetch: fetcher, outbound: { resolve_hostname: async () => [{ address: '140.82.112.5', family: 4 }] } });
            await connected.connect({ openai_api_key: 'connect-key' });
            assert.equal((await connected.fetch('clip.mp3')).text, 'transcribed clip');
            assert.equal(seen.at(-1), 'Bearer connect-key');
            const controller = new AbortController();
            controller.abort();
            await assert.rejects(
                () => explicit.fetch('clip.mp3', { signal: controller.signal }),
                (error: unknown) => error instanceof Error && error.name === 'AbortError',
            );
        } finally {
            if (previous === undefined) delete process.env.OPENAI_API_KEY;
            else process.env.OPENAI_API_KEY = previous;
        }
    });
});
