import assert from 'node:assert/strict';
import test from 'node:test';
import { extract_content } from '../extraction/content_extractor.js';
import { ConnectorRegistry } from '../../core/connectors/connector_registry.js';
import { create_connector_registry } from '../registry.js';
import { google_workspace_transport } from '../cloud/cloud_transports.js';
import { github_transport } from './github.js';
import { rest_transport } from './rest.js';

const resolve_hostname = async () => [{ address: '140.82.112.5', family: 4 }];

const with_env = async (values: Record<string, string | undefined>, action: () => Promise<void>) => {
    const previous = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(values)) {
        previous.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    try {
        await action();
    } finally {
        for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
};

test('rest transport gates env tokens behind allow_env_credentials while allowing explicit credentials', async () => {
    await with_env({ REST_POLICY_TOKEN: 'env-token' }, async () => {
        const seen: Array<string | null> = [];
        const fetcher = (async (_url: string | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            return Response.json([]);
        }) as typeof fetch;
        const options = {
            id: 'rest', display_name: 'REST', list_url: 'https://api.example.test/items', token_env: ['REST_POLICY_TOKEN'],
            fetch: fetcher, outbound: { resolve_hostname }, requests_per_second: 1000,
        };
        await new rest_transport(options).list({});
        assert.equal(seen.at(-1), 'Bearer env-token');
        await new rest_transport({ ...options, allow_env_credentials: false }).list({});
        assert.equal(seen.at(-1), null);
        const explicit = new rest_transport({ ...options, allow_env_credentials: false });
        await explicit.connect({ token: 'connect-token' });
        await explicit.list({});
        assert.equal(seen.at(-1), 'Bearer connect-token');
    });
});

test('cloud oauth transports ignore process-env tokens when env credentials are disabled', async () => {
    await with_env({ GOOGLE_ACCESS_TOKEN: 'env-google-token' }, async () => {
        const seen: Array<string | null> = [];
        const fetcher = (async (_url: string | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            return Response.json({ files: [] });
        }) as typeof fetch;
        const base = { fetch: fetcher, outbound: { resolve_hostname }, requests_per_second: 1000 };
        await new google_workspace_transport('drive', base).list({});
        assert.equal(seen.at(-1), 'Bearer env-google-token');
        await assert.rejects(
            () => new google_workspace_transport('drive', { ...base, allow_env_credentials: false }).list({}),
            (error: unknown) => (error as { code?: string }).code === 'missing_credentials',
        );
        await new google_workspace_transport('drive', { ...base, allow_env_credentials: false, access_token: 'config-google-token' }).list({});
        assert.equal(seen.at(-1), 'Bearer config-google-token');
    });
});

test('connector registry enforces allowlists and disables ambient credentials for caller sync', async () => {
    await with_env({ GITHUB_TOKEN: 'env-github-token' }, async () => {
        const seen: Array<string | null> = [];
        const fetcher = (async (url: string | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            const path = new URL(String(url)).pathname;
            if (path === '/repos/acme/widgets') return Response.json({ default_branch: 'main' });
            if (path === '/repos/acme/widgets/git/trees/main') return Response.json({ truncated: false, tree: [] });
            return new Response('not found', { status: 404 });
        }) as typeof fetch;
        const config = {
            owner: 'acme', repo: 'widgets', fetch: fetcher, outbound: { resolve_hostname }, requests_per_second: 1000,
        };
        const restricted = create_connector_registry({ allow_env_credentials: false, allowed_connector_ids: ['github'] });
        await restricted.load('github', config).listSources({ kinds: ['repository'] });
        assert.ok(seen.length > 0);
        assert.ok(seen.every((value) => value === null));
        assert.throws(() => restricted.load('local', { root: '/tmp' }), /connector not allowed/);

        const default_registry = create_connector_registry();
        await default_registry.load('github', config).listSources({ kinds: ['repository'] });
        assert.ok(seen.some((value) => value === 'Bearer env-github-token'));

        const custom = new ConnectorRegistry({ allow_env_credentials: false }).register('probe', (loaded_config) => {
            assert.equal(loaded_config?.allow_env_credentials, false);
            return restricted.load('github', config);
        });
        await custom.load('probe', {}).listSources({ kinds: ['repository'] });
    });
});

test('audio transcription ignores env keys and base URL unless env credentials are allowed', async () => {
    await with_env({
        OPENAI_API_KEY: 'env-openai-key',
        OM_OPENAI_API_KEY: undefined,
        OM_OPENAI_BASE_URL: 'https://env-base.example.test/v1',
    }, async () => {
        const calls: Array<{ url: string; authorization: string | null }> = [];
        const fetcher = (async (url: string | URL, init?: RequestInit) => {
            calls.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') });
            return Response.json({ text: 'transcribed', duration: 1.5 });
        }) as typeof fetch;
        const audio = { data: Buffer.from('fake audio'), content_type: 'audio', filename: 'clip.mp3', fetch: fetcher, outbound: { resolve_hostname } };
        await assert.rejects(
            () => extract_content({ ...audio, allow_env_credentials: false }),
            /requires OPENAI_API_KEY or openai_api_key/,
        );
        assert.equal(calls.length, 0);
        const explicit = await extract_content({ ...audio, allow_env_credentials: false, openai_api_key: 'explicit-key' });
        assert.equal(explicit.text, 'transcribed');
        assert.equal(calls.at(-1)?.authorization, 'Bearer explicit-key');
        assert.equal(calls.at(-1)?.url, 'https://api.openai.com/v1/audio/transcriptions');
        await extract_content(audio);
        assert.equal(calls.at(-1)?.authorization, 'Bearer env-openai-key');
        assert.equal(calls.at(-1)?.url, 'https://env-base.example.test/v1/audio/transcriptions');
    });
});

test('github transport env token is gated by allow_env_credentials but explicit token is always used', async () => {
    await with_env({ GITHUB_TOKEN: 'env-github-token', GH_TOKEN: undefined }, async () => {
        const seen: Array<string | null> = [];
        const fetcher = (async (_url: string | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('authorization'));
            return Response.json({ default_branch: 'main' });
        }) as typeof fetch;
        const base = { owner: 'acme', repo: 'widgets', fetch: fetcher, outbound: { resolve_hostname }, requests_per_second: 1000 };
        await new github_transport({ ...base, allow_env_credentials: false }).list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), null);
        await new github_transport({ ...base, allow_env_credentials: false, token: 'configured-token' }).list({ kinds: ['repository'] });
        assert.equal(seen.at(-1), 'Bearer configured-token');
    });
});
