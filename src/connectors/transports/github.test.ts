import test from 'node:test';
import assert from 'node:assert/strict';
import { connector_transport_error } from './base.js';
import { github_transport } from './github.js';
import type { source_query } from './types.js';

const resolve_hostname = async () => [{ address: '140.82.112.5', family: 4 }];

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
    outbound: { resolve_hostname },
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

test('github tree pagination honors cursor boundaries and rejects malformed cursors', async () => {
    const entries = Array.from({ length: 5 }, (_, index) => ({ path: `file${index}.txt`, type: 'blob', sha: `s${index}`, size: index }));
    const transport = new github_transport({
        owner: 'acme', repo: 'widgets', token: 'x', requests_per_second: 1_000, outbound: { resolve_hostname },
        fetch: async (url) => {
            const path = new URL(String(url)).pathname;
            if (path === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
            if (path === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: false, tree: entries });
            return new Response('not found', { status: 404 });
        },
    });
    const first = await transport.list({ kinds: ['file'], limit: 2 });
    assert.deepEqual(first.items.map((item) => item.path), ['file0.txt', 'file1.txt']);
    assert.equal(first.next_cursor, '2');
    assert.equal(first.total, 5);
    const second = await transport.list({ kinds: ['file'], limit: 2, cursor: first.next_cursor });
    assert.deepEqual(second.items.map((item) => item.path), ['file2.txt', 'file3.txt']);
    assert.equal(second.next_cursor, '4');
    const third = await transport.list({ kinds: ['file'], limit: 2, cursor: second.next_cursor });
    assert.deepEqual(third.items.map((item) => item.path), ['file4.txt']);
    assert.equal(third.next_cursor, null);
    const end = await transport.list({ kinds: ['file'], limit: 2, cursor: '5' });
    assert.deepEqual(end.items, []);
    assert.equal(end.next_cursor, null);
    for (const cursor of ['abc', '-1', '1.5']) {
        await assert.rejects(
            () => transport.list({ kinds: ['file'], cursor }),
            (error: unknown) => error instanceof connector_transport_error && error.code === 'invalid_cursor',
        );
    }
});

test('github truncated trees fall back to walking contents recursively', async () => {
    const requested: string[] = [];
    const transport = new github_transport({
        owner: 'acme', repo: 'widgets', token: 'x', requests_per_second: 1_000, outbound: { resolve_hostname },
        fetch: async (url) => {
            const parsed = new URL(String(url));
            requested.push(parsed.pathname);
            if (parsed.pathname === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
            if (parsed.pathname === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: true, tree: [] });
            if (parsed.pathname === '/repos/acme/widgets/contents/') {
                assert.equal(parsed.searchParams.get('ref'), 'main');
                return Response.json([
                    { path: 'README.md', type: 'file', sha: 'r1', size: 2 },
                    { path: 'src', type: 'dir', sha: 'd1' },
                ]);
            }
            if (parsed.pathname === '/repos/acme/widgets/contents/src') {
                return Response.json([{ path: 'src/a.ts', type: 'file', sha: 'a1', size: 1 }]);
            }
            return new Response('not found', { status: 404 });
        },
    });
    const page = await transport.list({ kinds: ['file', 'directory'] });
    assert.ok(requested.includes('/repos/acme/widgets/git/trees/main'));
    assert.ok(requested.includes('/repos/acme/widgets/contents/'));
    assert.ok(requested.includes('/repos/acme/widgets/contents/src'));
    assert.deepEqual(page.items.map((item) => item.path), ['README.md', 'src', 'src/a.ts']);
});

test('github authorization header follows configured token and env policy', async () => {
    const previous = { github: process.env.GITHUB_TOKEN, gh: process.env.GH_TOKEN };
    const seen: Array<string | null> = [];
    const make = (options: Record<string, unknown> = {}) => new github_transport({
        owner: 'acme', repo: 'widgets', requests_per_second: 1_000, outbound: { resolve_hostname },
        fetch: async (_url, init) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            return Response.json({ default_branch: 'main' });
        },
        ...options,
    });
    try {
        delete process.env.GITHUB_TOKEN;
        delete process.env.GH_TOKEN;
        await make().list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), null);

        process.env.GITHUB_TOKEN = 'env-token';
        delete process.env.GH_TOKEN;
        await make().list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), 'Bearer env-token');
        await make({ allow_env_credentials: false }).list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), null);
        await make({ allow_env_credentials: false, token: 'configured-token' }).list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), 'Bearer configured-token');

        delete process.env.GITHUB_TOKEN;
        process.env.GH_TOKEN = 'gh-token';
        await make().list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), 'Bearer gh-token');
    } finally {
        if (previous.github === undefined) delete process.env.GITHUB_TOKEN;
        else process.env.GITHUB_TOKEN = previous.github;
        if (previous.gh === undefined) delete process.env.GH_TOKEN;
        else process.env.GH_TOKEN = previous.gh;
    }
});

test('github inspection propagates aborts instead of recording them as analysis errors', async () => {
    const controller = new AbortController();
    let content_calls = 0;
    const transport = new github_transport({
        owner: 'acme', repo: 'widgets', token: 'x', requests_per_second: 1_000, include_file_history: false,
        outbound: { resolve_hostname },
        fetch: async (url) => {
            const path = new URL(String(url)).pathname;
            if (path === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
            if (path === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: false, tree: [
                { path: 'a.txt', type: 'blob', sha: 'a', size: 1 },
                { path: 'b.txt', type: 'blob', sha: 'b', size: 1 },
            ] });
            if (path === '/repos/acme/widgets/languages') return Response.json({});
            if (/\/(branches|tags|releases|contributors)$/.test(path)) return Response.json([]);
            if (path.startsWith('/repos/acme/widgets/contents/')) {
                content_calls++;
                controller.abort();
                throw new DOMException('aborted', 'AbortError');
            }
            return new Response('not found', { status: 404 });
        },
    });
    await assert.rejects(
        () => transport.inspect_repository({ analyze_files: true, signal: controller.signal }),
        (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
    assert.equal(content_calls, 1);
});

test('github restricts download_url hosts and strips authorization on downloads', async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const contents = (download_url: string) => Response.json({
        type: 'file', sha: 'b1', size: 5, download_url,
        html_url: 'https://github.com/acme/widgets/blob/main/file.md', git_url: 'git://x', url: 'https://api.github.com/x',
    });
    const transport = new github_transport({
        owner: 'acme', repo: 'widgets', token: 'secret-token', requests_per_second: 1_000, include_file_history: false,
        outbound: { resolve_hostname },
        fetch: async (url, init) => {
            const parsed = new URL(String(url));
            calls.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') });
            if (parsed.pathname === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
            if (parsed.pathname === '/repos/acme/widgets/contents/BAD.md') return contents('http://169.254.169.254/latest/meta-data');
            if (parsed.pathname === '/repos/acme/widgets/contents/EVIL.md') return contents('https://evil.example/secret');
            if (parsed.pathname === '/repos/acme/widgets/contents/OK.md') return contents('https://raw.githubusercontent.com/acme/widgets/main/OK.md');
            if (String(url) === 'https://raw.githubusercontent.com/acme/widgets/main/OK.md') return new Response('hello');
            return new Response('not found', { status: 404 });
        },
    });
    for (const name of ['BAD', 'EVIL']) {
        await assert.rejects(
            () => transport.fetch(`github:acme/widgets:file:${name}.md`),
            (error: unknown) => error instanceof connector_transport_error && error.code === 'blocked_url',
        );
    }
    assert.equal(calls.some((call) => call.url.includes('169.254.169.254') || call.url.includes('evil.example')), false);
    const fetched = await transport.fetch('github:acme/widgets:file:OK.md');
    assert.equal(fetched.text, 'hello');
    const download = calls.find((call) => call.url === 'https://raw.githubusercontent.com/acme/widgets/main/OK.md');
    assert.ok(download);
    assert.equal(download.authorization, null);
    const api = calls.find((call) => call.url.includes('/contents/OK.md'));
    assert.equal(api?.authorization, 'Bearer secret-token');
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
