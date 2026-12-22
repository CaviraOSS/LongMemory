import test from 'node:test';
import assert from 'node:assert/strict';
import { github_transport } from './github.js';
import type { source_query } from './types.js';

const tree = [
    { path: 'src', type: 'tree', sha: 't1' },
    { path: 'src/a.ts', type: 'blob', sha: 'b1', size: 1 },
    { path: 'src-old', type: 'tree', sha: 't2' },
    { path: 'src-old/b.ts', type: 'blob', sha: 'b2', size: 1 },
    { path: 'srcmap.json', type: 'blob', sha: 'b3', size: 1 },
];

const transport = () => new github_transport({
    owner: 'acme',
    repo: 'widgets',
    token: 'x',
    requests_per_second: 1_000,
    fetch: async (url) => {
        const { pathname: path, searchParams } = new URL(String(url));
        if (path === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
        if (path === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: false, tree });
        if (path === '/repos/acme/widgets/issues') {
            const page = Number(searchParams.get('page'));
            return Response.json([{ number: page, title: `Issue ${page}` }]);
        }
        return new Response('not found', { status: 404 });
    },
});

test('path filter matches the directory, not every path that starts with its name', async () => {
    const page = await transport().list({ path: 'src', kinds: ['file', 'directory'] });
    assert.deepEqual(page.items.map((item) => item.path), ['src', 'src/a.ts']);
});

test('path filter accepts leading and trailing slashes', async () => {
    const page = await transport().list({ path: '/src/', kinds: ['file'] });
    assert.deepEqual(page.items.map((item) => item.path), ['src/a.ts']);
});

test('path filter can name a single file', async () => {
    const page = await transport().list({ path: 'srcmap.json' });
    assert.deepEqual(page.items.map((item) => item.path), ['srcmap.json']);
});

test('file cursors advance across the filtered tree and stop on the last page', async () => {
    const github = transport();
    const query = { limit: 1, search: '.ts' };
    const first = await github.list(query);
    const second = await github.list({ ...query, cursor: first.next_cursor });
    assert.deepEqual(first.items.map((item) => item.path), ['src/a.ts']);
    assert.deepEqual(second.items.map((item) => item.path), ['src-old/b.ts']);
    assert.equal(second.total, 2);
    assert.equal(second.next_cursor, null);
});

test('directory and file pages use a cumulative offset', async () => {
    const github = transport();
    const query: source_query = { kinds: ['directory', 'file'], limit: 2 };
    const first = await github.list(query);
    const second = await github.list({ ...query, cursor: first.next_cursor });
    const last = await github.list({ ...query, cursor: second.next_cursor });
    assert.deepEqual([first.next_cursor, second.next_cursor, last.next_cursor], ['2', '4', null]);
    const items = [...first.items, ...second.items, ...last.items];
    assert.deepEqual(items.map((item) => item.path), tree.map((item) => item.path));
});

test('issue cursors still select a GitHub page without slicing it again', async () => {
    const page = await transport().list({ kinds: ['issue'], limit: 1, cursor: '2' });
    assert.deepEqual(page.items.map((item) => item.name), ['Issue 2']);
    assert.equal(page.next_cursor, '3');
});

test('tree cursors must be non-negative safe integer offsets', async () => {
    const github = transport();
    for (const cursor of ['-1', '1.5', 'oops', '9007199254740992', '', ' ', '0x10']) {
        await assert.rejects(github.list({ cursor }), { code: 'invalid_cursor' });
    }
    assert.deepEqual(await github.list({ cursor: '0' }), await github.list());
});

test('mixed listings allow a snapshot but never offer or accept an ambiguous cursor', async () => {
    const github = transport();
    const query: source_query = { kinds: ['file', 'issue'], limit: 1 };
    const page = await github.list(query);
    assert.equal(page.items[0].path, 'src/a.ts');
    assert.equal(page.next_cursor, null);
    await assert.rejects(github.list({ ...query, cursor: '1' }), { code: 'invalid_cursor' });
    await assert.rejects(github.list({ kinds: ['directory', 'commit'], cursor: '0' }), { code: 'invalid_cursor' });
});
