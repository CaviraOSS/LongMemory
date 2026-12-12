import test from 'node:test';
import assert from 'node:assert/strict';
import { github_transport } from './github.js';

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
        const path = new URL(String(url)).pathname;
        if (path === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
        if (path === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: false, tree });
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
