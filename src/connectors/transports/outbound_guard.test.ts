import assert from 'node:assert/strict';
import test from 'node:test';
import { extract_url } from '../extraction/content_extractor.js';
import { guarded_fetch, is_blocked_address, outbound_request_error } from './outbound_guard.js';

const public_resolver = async () => [{ address: '140.82.112.5', family: 4 }];

const expect_outbound_error = async (action: () => Promise<unknown>, code: string) => {
    await assert.rejects(action, (error: unknown) => error instanceof outbound_request_error && error.code === code);
};

test('outbound guard blocks private, loopback, link-local and metadata addresses', () => {
    for (const address of [
        '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0',
        '100.64.0.1', '198.18.0.1', '224.0.0.1', '168.63.129.16', '::1', '::', 'fc00::1',
        'fd00:ec2::254', 'fe80::1', '::ffff:127.0.0.1', '2002:7f00:1::1',
    ]) assert.equal(is_blocked_address(address), true, address);
    for (const address of ['8.8.8.8', '140.82.112.5', '2606:4700:4700::1111']) assert.equal(is_blocked_address(address), false, address);
});

test('outbound guard only allows http and https schemes', async () => {
    let called = false;
    const fetcher = (async () => { called = true; return new Response('ok'); }) as typeof fetch;
    for (const url of ['file:///etc/passwd', 'ftp://example.test/file', 'data:text/plain,hi']) {
        await expect_outbound_error(() => guarded_fetch(url, {}, { fetch: fetcher }), 'blocked_url');
    }
    assert.equal(called, false);
});

test('outbound guard blocks literal and DNS-resolved private addresses before fetching', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response('ok'); }) as typeof fetch;
    await expect_outbound_error(() => guarded_fetch('http://127.0.0.1/admin', {}, { fetch: fetcher }), 'blocked_address');
    await expect_outbound_error(() => guarded_fetch('http://[::1]/admin', {}, { fetch: fetcher }), 'blocked_address');
    await expect_outbound_error(() => guarded_fetch('http://169.254.169.254/latest/meta-data', {}, { fetch: fetcher }), 'blocked_address');
    await expect_outbound_error(() => guarded_fetch('https://rebind.test/', {}, {
        fetch: fetcher,
        resolve_hostname: async () => [{ address: '10.0.0.5', family: 4 }],
    }), 'blocked_address');
    await expect_outbound_error(() => guarded_fetch('https://rebind.test/', {}, {
        fetch: fetcher,
        resolve_hostname: async () => [{ address: '93.184.216.34', family: 4 }, { address: '::1', family: 6 }],
    }), 'blocked_address');
    assert.equal(calls, 0);
});

test('outbound guard fails closed on DNS errors and empty answers, and enforces host allowlists', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response('ok'); }) as typeof fetch;
    await expect_outbound_error(() => guarded_fetch('https://missing.test/', {}, {
        fetch: fetcher,
        resolve_hostname: async () => { throw new Error('NXDOMAIN'); },
    }), 'dns_resolution_failed');
    await expect_outbound_error(() => guarded_fetch('https://empty.test/', {}, {
        fetch: fetcher,
        resolve_hostname: async () => [],
    }), 'dns_resolution_failed');
    await expect_outbound_error(() => guarded_fetch('https://blocked.test/', {}, {
        fetch: fetcher,
        allowed_hosts: ['*.example.test', 'example.test'],
        resolve_hostname: public_resolver,
    }), 'blocked_host');
    assert.equal(calls, 0);
    const response = await guarded_fetch('https://api.example.test/x', {}, {
        fetch: fetcher,
        allowed_hosts: ['*.example.test'],
        resolve_hostname: public_resolver,
    });
    assert.equal(await response.text(), 'ok');
});

test('private network access requires explicit opt-in', async () => {
    const url = 'http://127.0.0.1:8080/health';
    await assert.rejects(() => guarded_fetch(url, {}, { fetch: async () => new Response('ok') }), /blocked address/);
    const response = await guarded_fetch(url, {}, { fetch: async () => new Response('local'), allow_private_networks: true });
    assert.equal(await response.text(), 'local');
});

test('redirects are manual, validated per hop, capped and strip credentials cross-origin', async () => {
    const seen: Array<{ url: string; headers: Headers; redirect: string | undefined }> = [];
    const fetcher = (async (input: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const url = String(input);
        seen.push({ url, headers, redirect: init?.redirect });
        if (url.startsWith('https://api.example.test/start')) {
            return new Response(null, { status: 302, headers: { location: 'https://api.example.test/same-origin' } });
        }
        if (url.startsWith('https://api.example.test/same-origin')) {
            return new Response(null, { status: 302, headers: { location: '/final' } });
        }
        if (url === 'https://api.example.test/final') return new Response('same');
        if (url.startsWith('https://api.example.test/cross')) {
            return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/file' } });
        }
        if (url === 'https://cdn.example.test/file') return new Response('cross');
        if (url.startsWith('https://api.example.test/escape')) {
            return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } });
        }
        return new Response('missing', { status: 404 });
    }) as typeof fetch;
    const options = { fetch: fetcher, resolve_hostname: public_resolver };
    const same = await guarded_fetch('https://api.example.test/start', { headers: { authorization: 'Bearer secret', cookie: 'a=1' } }, options);
    assert.equal(await same.text(), 'same');
    assert.equal(seen[0].redirect, 'manual');
    assert.equal(seen[1].headers.get('authorization'), 'Bearer secret');
    assert.equal(seen[2].headers.get('authorization'), 'Bearer secret');
    assert.equal(same.url, 'https://api.example.test/final');
    assert.equal(same.redirected, true);
    seen.length = 0;
    const cross = await guarded_fetch('https://api.example.test/cross', { headers: { authorization: 'Bearer secret', cookie: 'a=1', 'x-api-key': 'k' } }, options);
    assert.equal(await cross.text(), 'cross');
    assert.equal(seen[0].headers.get('authorization'), 'Bearer secret');
    assert.equal(seen[1].headers.get('authorization'), null);
    assert.equal(seen[1].headers.get('cookie'), null);
    assert.equal(seen[1].headers.get('x-api-key'), null);
    seen.length = 0;
    await expect_outbound_error(() => guarded_fetch('https://api.example.test/escape', {}, options), 'blocked_address');
    assert.equal(seen.length, 1);
});

test('cross-origin redirects strip custom connector auth headers while same-origin redirects keep them', async () => {
    const seen: Array<{ url: string; headers: Headers }> = [];
    const fetcher = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        seen.push({ url, headers: new Headers(init?.headers) });
        if (url === 'https://api.example.test/start') return new Response(null, { status: 302, headers: { location: '/same-origin' } });
        if (url === 'https://api.example.test/same-origin') return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/file' } });
        return new Response('ok');
    }) as typeof fetch;
    const headers = {
        authorization: 'Bearer secret',
        'x-connector-token': 'connector-secret',
        'x-connector-signature': 'signature-secret',
        accept: 'application/json',
        'x-trace-id': 'trace-1',
    };
    const response = await guarded_fetch('https://api.example.test/start', { headers }, { fetch: fetcher, resolve_hostname: public_resolver });
    assert.equal(await response.text(), 'ok');
    assert.equal(seen.length, 3);
    for (const index of [0, 1]) {
        assert.equal(seen[index].headers.get('authorization'), 'Bearer secret');
        assert.equal(seen[index].headers.get('x-connector-token'), 'connector-secret');
        assert.equal(seen[index].headers.get('x-connector-signature'), 'signature-secret');
        assert.equal(seen[index].headers.get('x-trace-id'), 'trace-1');
    }
    for (const name of ['authorization', 'x-connector-token', 'x-connector-signature', 'x-trace-id']) {
        assert.equal(seen[2].headers.get(name), null, `${name} must be stripped cross-origin`);
    }
    assert.equal(seen[2].headers.get('accept'), 'application/json', 'safe headers remain');
});

test('outbound guard enforces redirect limits and response size limits', async () => {
    const redirects = (async (input: string | URL) => new Response(null, { status: 302, headers: { location: `/hop${Number(new URL(String(input)).pathname.slice(4)) + 1}` } })) as typeof fetch;
    await expect_outbound_error(() => guarded_fetch('https://api.example.test/hop0', {}, { fetch: redirects, resolve_hostname: public_resolver, max_redirects: 2 }), 'too_many_redirects');

    await expect_outbound_error(() => guarded_fetch('https://api.example.test/big', {}, {
        fetch: async () => new Response('123456', { headers: { 'content-length': '6' } }),
        resolve_hostname: public_resolver,
        max_response_bytes: 5,
    }), 'response_too_large');

    const streamed = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new Uint8Array(4));
            controller.enqueue(new Uint8Array(4));
            controller.close();
        },
    });
    await expect_outbound_error(() => guarded_fetch('https://api.example.test/stream', {}, {
        fetch: async () => new Response(streamed),
        resolve_hostname: public_resolver,
        max_response_bytes: 5,
    }), 'response_too_large');
});

test('content extractor URL fetches use the outbound guard', async () => {
    let called = false;
    const fetcher = (async () => { called = true; return new Response('<p>secret</p>', { headers: { 'content-type': 'text/html' } }); }) as typeof fetch;
    await expect_outbound_error(() => extract_url('http://169.254.169.254/latest/meta-data', { fetch: fetcher }), 'blocked_address');
    assert.equal(called, false);
    const extracted = await extract_url('https://docs.example.test/page', {
        fetch: fetcher,
        outbound: { resolve_hostname: public_resolver },
    });
    assert.equal(called, true);
    assert.match(extracted.text, /secret/);
    assert.equal(extracted.metadata.source_url, 'https://docs.example.test/page');
});

test('content extractor URL fetches honor caller aborts and timeouts', async () => {
    let called = 0;
    const fetcher = (async () => { called++; return new Response('ok'); }) as typeof fetch;
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
        () => extract_url('https://docs.example.test/page', { fetch: fetcher, signal: controller.signal, outbound: { resolve_hostname: public_resolver } }),
        (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
    assert.equal(called, 0);

    const hanging = (async (_input: string | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) { reject(new Error('missing signal')); return; }
        if (signal.aborted) { reject(signal.reason); return; }
        // AbortSignal.timeout() does not keep the event loop alive; a real pending request does, through its socket.
        const pending = setTimeout(() => reject(new Error('request was left running')), 5_000);
        signal.addEventListener('abort', () => { clearTimeout(pending); reject(signal.reason); }, { once: true });
    })) as typeof fetch;
    await assert.rejects(
        () => extract_url('https://docs.example.test/slow', { fetch: hanging, timeout_ms: 20, outbound: { resolve_hostname: public_resolver } }),
        (error: unknown) => (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) || /timeout|abort/i.test(String(error)),
    );
});
