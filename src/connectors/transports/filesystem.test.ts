import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filesystem_transport } from './filesystem.js';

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
