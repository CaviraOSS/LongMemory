import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { connector_transport_error } from './base.js';
import { filesystem_transport } from './filesystem.js';

const expect_code = async (action: () => Promise<unknown>, code: string) => {
    await assert.rejects(action, (error: unknown) => error instanceof connector_transport_error && error.code === code);
};

const with_root = async (action: (root: string, outside: string) => Promise<void>) => {
    const base = mkdtempSync(join(tmpdir(), 'lm-fs-'));
    const root = join(base, 'root');
    const outside = join(base, 'outside.txt');
    mkdirSync(root);
    writeFileSync(outside, 'outside secret');
    try {
        await action(root, outside);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
};

test('filesystem rejects missing and non-directory roots with invalid_root', async () => {
    const base = mkdtempSync(join(tmpdir(), 'lm-fs-root-'));
    try {
        const missing = join(base, 'missing');
        await expect_code(() => new filesystem_transport({ root: missing }).list(), 'invalid_root');
        const file = join(base, 'root.txt');
        writeFileSync(file, 'not a directory');
        await expect_code(() => new filesystem_transport({ root: file }).list(), 'invalid_root');
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('filesystem rejects traversal, absolute, encoded, NUL, backslash and drive paths', async () => {
    await with_root(async (root, _outside) => {
        writeFileSync(join(root, 'notes.txt'), 'safe');
        mkdirSync(join(root, 'sub'));
        writeFileSync(join(root, 'sub', 'child.txt'), 'child');
        const transport = new filesystem_transport({ root });
        const invalid = [
            '../outside.txt', 'sub/../../outside.txt', '/etc/passwd', root, '%2e%2e%2foutside.txt',
            'sub%2fchild.txt', 'sub%5cchild.txt', 'a%00b', 'a\0b', '..\\outside.txt', 'C:\\outside.txt',
        ];
        for (const path of invalid) await expect_code(() => transport.fetch(path), 'path_escape');
        await expect_code(() => transport.list({ path: '../outside.txt' }), 'path_escape');
        await expect_code(() => transport.list({ path: '/etc' }), 'path_escape');
        assert.equal((await transport.fetch('notes.txt')).text, 'safe');
    });
});

test('filesystem reports missing files, directories and oversized files', async () => {
    await with_root(async (root) => {
        writeFileSync(join(root, 'small.txt'), '12345');
        mkdirSync(join(root, 'folder'));
        const transport = new filesystem_transport({ root, max_file_bytes: 4 });
        await expect_code(() => transport.fetch('missing.txt'), 'not_file');
        await expect_code(() => transport.fetch('folder'), 'not_file');
        await expect_code(() => transport.fetch('small.txt'), 'file_too_large');
        assert.deepEqual((await transport.list({ limit: 10 })).items, []);
    });
});

test('filesystem refuses symlink escapes and loops while optionally following in-root symlinks', async () => {
    await with_root(async (root, outside) => {
        writeFileSync(join(root, 'notes.txt'), 'inside');
        mkdirSync(join(root, 'dir'));
        writeFileSync(join(root, 'dir', 'nested.txt'), 'nested');
        symlinkSync(outside, join(root, 'escape.txt'));
        symlinkSync(join(root, 'notes.txt'), join(root, 'inside-link.txt'));
        symlinkSync(join(root, 'escape.txt'), join(root, 'chain.txt'));
        symlinkSync(join(root, 'self.txt'), join(root, 'self.txt'));
        mkdirSync(join(root, 'dir', 'loop-target'));
        symlinkSync(join(root, 'dir'), join(root, 'dir', 'loop'));

        const safe = new filesystem_transport({ root });
        assert.equal((await safe.fetch('notes.txt')).text, 'inside');
        await expect_code(() => safe.fetch('inside-link.txt'), 'not_file');
        await expect_code(() => safe.fetch('escape.txt'), 'path_escape');
        await expect_code(() => safe.fetch('chain.txt'), 'path_escape');
        await expect_code(() => safe.fetch('self.txt'), 'not_file');
        const safe_list = await safe.list({});
        assert.deepEqual(safe_list.items.map((item) => item.id), ['dir/nested.txt', 'notes.txt']);

        const following = new filesystem_transport({ root, follow_symlinks: true });
        assert.equal((await following.fetch('inside-link.txt')).text, 'inside');
        await expect_code(() => following.fetch('escape.txt'), 'path_escape');
        await expect_code(() => following.fetch('chain.txt'), 'path_escape');
        await expect_code(() => following.fetch('self.txt'), 'not_file');
        const listed = await following.list({});
        const ids = listed.items.map((item) => item.id);
        assert.ok(ids.includes('notes.txt'));
        assert.ok(ids.includes('inside-link.txt'));
        assert.ok(ids.includes('dir/nested.txt'));
        assert.ok(!ids.some((id) => /escape|chain|self|loop\/loop/.test(id)));
        assert.equal(new Set(ids).size, ids.length);
    });
});

test('filesystem honors caller abort signals in list and fetch', async () => {
    await with_root(async (root) => {
        writeFileSync(join(root, 'notes.txt'), 'inside');
        const transport = new filesystem_transport({ root });
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(
            () => transport.fetch('notes.txt', { signal: controller.signal }),
            (error: unknown) => error instanceof Error && error.name === 'AbortError',
        );
        await assert.rejects(
            () => transport.list({}, { signal: controller.signal }),
            (error: unknown) => error instanceof Error && error.name === 'AbortError',
        );
    });
});

test('filesystem paginates deterministically and rejects malformed cursors', async () => {
    await with_root(async (root) => {
        for (const name of ['e.txt', 'b.txt', 'd.txt', 'a.txt', 'c.txt']) writeFileSync(join(root, name), name);
        const transport = new filesystem_transport({ root });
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
        for (const cursor of ['-1', 'abc', '1.5', 'NaN']) await expect_code(() => transport.list({ cursor }), 'invalid_cursor');
    });
});

const tree = async () => {
    const root = await mkdtemp(join(tmpdir(), 'longmemory-fs-'));
    await writeFile(join(root, 'a.txt'), 'alpha');
    await mkdir(join(root, 'sub'));
    await writeFile(join(root, 'sub', 'b.txt'), 'beta');
    await symlink(join(root, 'a.txt'), join(root, 'link.txt'));
    await symlink(join(root, 'sub'), join(root, 'linkdir'));
    await symlink(root, join(root, 'sub', 'loop'));
    await symlink(join(root, 'missing.txt'), join(root, 'broken.txt'));
    return root;
};

test('follow_symlinks lists and fetches linked files and walks linked directories', async () => {
    const root = await tree();
    try {
        const transport = new filesystem_transport({ root, follow_symlinks: true });
        const page = await transport.list({});
        assert.deepEqual(page.items.map((item) => item.id), ['a.txt', 'link.txt', 'linkdir/b.txt', 'sub/b.txt']);
        assert.equal(page.items.find((item) => item.id === 'link.txt')?.size, 5);
        assert.equal((await transport.fetch('link.txt')).text, 'alpha');
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('links are skipped and not fetched when follow_symlinks is off', async () => {
    const root = await tree();
    try {
        const transport = new filesystem_transport({ root });
        const page = await transport.list({});
        assert.deepEqual(page.items.map((item) => item.id), ['a.txt', 'sub/b.txt']);
        await assert.rejects(transport.fetch('link.txt'), { code: 'not_file' });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
