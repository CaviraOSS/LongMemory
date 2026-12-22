import test from 'node:test';
import assert from 'node:assert/strict';
import { github_transport } from './github.js';

const transport = (rate_headers: Record<string, string>) => new github_transport({
    owner: 'acme',
    repo: 'widgets',
    token: 'x',
    requests_per_second: 1_000,
    outbound: { resolve_hostname: async () => [{ address: '140.82.112.5', family: 4 }] },
    fetch: async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/repos/acme/widgets') return Response.json({ default_branch: 'main' }, { headers: rate_headers });
        if (path === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: false, tree: [] }, { headers: rate_headers });
        return new Response('not found', { status: 404 });
    },
});

test('an exhausted quota reports remaining 0, not unknown', async () => {
    const page = await transport({
        'x-ratelimit-limit': '60',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-used': '60',
        'x-ratelimit-reset': '1700000000',
        'x-ratelimit-resource': 'core',
    }).list({});
    assert.deepEqual(page.metadata?.rate_limit, {
        limit: 60,
        remaining: 0,
        used: 60,
        reset_at: '2023-11-14T22:13:20.000Z',
        resource: 'core',
    });
});

test('a fresh quota reports used 0, and missing headers stay unknown', async () => {
    const fresh = await transport({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '5000', 'x-ratelimit-used': '0' }).list({});
    assert.equal((fresh.metadata?.rate_limit as Record<string, unknown>).used, 0);
    const bare = await transport({}).list({});
    assert.deepEqual(bare.metadata?.rate_limit, { limit: null, remaining: null, used: null, reset_at: null, resource: null });
});
