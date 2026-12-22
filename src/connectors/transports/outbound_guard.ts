/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                      /____/                                 /____/
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/connectors/transports/outbound_guard.ts
*  usage : validates outbound connector and extractor HTTP requests
*/

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type outbound_address = { address: string; family: number };
export type outbound_resolver = (hostname: string) => Promise<readonly outbound_address[]>;

export type outbound_request_options = {
    fetch?: typeof fetch;
    resolve_hostname?: outbound_resolver;
    max_redirects?: number;
    max_response_bytes?: number;
    allow_private_networks?: boolean;
    allowed_hosts?: readonly string[];
};

export type outbound_error_code =
    | 'blocked_url'
    | 'blocked_host'
    | 'blocked_address'
    | 'dns_resolution_failed'
    | 'too_many_redirects'
    | 'response_too_large';

export class outbound_request_error extends Error {
    constructor(readonly code: outbound_error_code, message: string) {
        super(message);
        this.name = 'outbound_request_error';
    }
}

// Forward only headers that cannot carry credentials once a request leaves its original origin.
// An allowlist keeps custom connector auth headers from leaking on redirects or discovered URLs.
const CROSS_ORIGIN_SAFE_HEADERS = new Set([
    'accept', 'accept-encoding', 'accept-language', 'content-type', 'range', 'user-agent',
    'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since',
]);
const default_max_redirects = 5;
const default_max_response_bytes = 25 * 1024 * 1024;

export function without_sensitive_headers(headers?: ConstructorParameters<typeof Headers>[0]): Headers {
    const source = new Headers(headers);
    const result = new Headers();
    for (const [name, value] of source) {
        if (CROSS_ORIGIN_SAFE_HEADERS.has(name.toLowerCase())) result.set(name, value);
    }
    return result;
}

const default_resolver: outbound_resolver = async (hostname) => {
    const entries = await lookup(hostname, { all: true, verbatim: true });
    return entries.map((entry) => ({ address: entry.address, family: entry.family }));
};

const ipv4_bytes = (address: string): number[] | null => {
    const parts = address.split('.');
    if (parts.length !== 4) return null;
    const bytes = parts.map((part) => /^\d{1,3}$/.test(part) ? Number(part) : NaN);
    return bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255) ? bytes : null;
};

const ipv6_bytes = (raw: string): number[] | null => {
    let address = raw.toLowerCase();
    const zone = address.indexOf('%');
    if (zone >= 0) address = address.slice(0, zone);
    if (!address.includes(':')) return null;
    const last_colon = address.lastIndexOf(':');
    const last = address.slice(last_colon + 1);
    if (last.includes('.')) {
        const v4 = ipv4_bytes(last);
        if (!v4) return null;
        const high = ((v4[0] << 8) | v4[1]).toString(16);
        const low = ((v4[2] << 8) | v4[3]).toString(16);
        address = `${address.slice(0, last_colon + 1)}${high}:${low}`;
    }
    const halves = address.split('::');
    if (halves.length > 2) return null;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    if (halves.length === 1 && (address.startsWith(':') || address.endsWith(':'))) return null;
    if (![...left, ...right].every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
    let groups: string[];
    if (halves.length === 2) {
        const missing = 8 - left.length - right.length;
        if (missing < 1) return null;
        groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
    } else {
        if (left.length !== 8) return null;
        groups = left;
    }
    const bytes: number[] = [];
    for (const group of groups) {
        const value = Number.parseInt(group, 16);
        bytes.push((value >> 8) & 0xff, value & 0xff);
    }
    return bytes;
};

const contains_blocked_ipv4 = (bytes: number[]): boolean => {
    const [a, b, c, d] = bytes;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 88 && c === 99) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a === 168 && b === 63 && c === 129 && d === 16) return true;
    if (a >= 224) return true;
    return false;
};

const contains_blocked_ipv6 = (bytes: number[]): boolean => {
    if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return contains_blocked_ipv4(bytes.slice(12));
    if (bytes.slice(0, 12).every((byte) => byte === 0)) return true;
    if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes.slice(4, 12).every((byte) => byte === 0)) return contains_blocked_ipv4(bytes.slice(12));
    if (bytes[0] === 0x20 && bytes[1] === 0x02) return contains_blocked_ipv4(bytes.slice(2, 6));
    if ((bytes[0] & 0xfe) === 0xfc) return true;
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return true;
    if (bytes[0] === 0xff) return true;
    if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes.slice(2, 8).every((byte) => byte === 0)) return true;
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true;
    return false;
};

export const is_blocked_address = (raw: string): boolean => {
    const address = raw.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    const family = isIP(address);
    if (family === 4) {
        const bytes = ipv4_bytes(address);
        return !bytes || contains_blocked_ipv4(bytes);
    }
    if (family === 6) {
        const bytes = ipv6_bytes(address);
        return !bytes || contains_blocked_ipv6(bytes);
    }
    return true;
};

const normalize_host = (hostname: string): string => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

const host_allowed = (hostname: string, allowed: readonly string[]): boolean => allowed.some((entry) => {
    const rule = entry.toLowerCase();
    if (rule.startsWith('*.')) {
        const suffix = rule.slice(1);
        return hostname.endsWith(suffix) && hostname.length > suffix.length;
    }
    if (rule.startsWith('.')) return hostname.endsWith(rule);
    return hostname === rule;
});

async function assert_outbound_url(url: URL, options: outbound_request_options, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new outbound_request_error('blocked_url', `outbound URL scheme is not allowed: ${url.protocol}`);
    }
    const hostname = normalize_host(url.hostname);
    if (!hostname) throw new outbound_request_error('blocked_url', 'outbound URL has no host');
    if (options.allowed_hosts && !host_allowed(hostname, options.allowed_hosts)) {
        throw new outbound_request_error('blocked_host', `outbound host is not allowed: ${hostname}`);
    }
    if (options.allow_private_networks) return;
    const literal = isIP(hostname);
    let addresses: readonly outbound_address[];
    if (literal) {
        addresses = [{ address: hostname, family: literal }];
    } else {
        const resolver = options.resolve_hostname ?? default_resolver;
        try {
            addresses = await resolver(hostname);
        } catch (error) {
            if (signal?.aborted) throw signal.reason ?? error;
            throw new outbound_request_error('dns_resolution_failed', `could not resolve outbound host ${hostname}: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!addresses.length) throw new outbound_request_error('dns_resolution_failed', `outbound host resolved to no addresses: ${hostname}`);
    }
    for (const entry of addresses) {
        if (is_blocked_address(entry.address)) {
            throw new outbound_request_error('blocked_address', `outbound host ${hostname} resolved to a blocked address: ${entry.address}`);
        }
    }
}

async function read_limited_body(response: Response, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
    const declared = response.headers.get('content-length');
    if (declared !== null) {
        const size = Number(declared);
        if (Number.isFinite(size) && size > limit) {
            await response.body?.cancel().catch(() => {});
            throw new outbound_request_error('response_too_large', `outbound response exceeds ${limit} bytes`);
        }
    }
    if (!response.body) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > limit) throw new outbound_request_error('response_too_large', `outbound response exceeds ${limit} bytes`);
        return bytes;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            signal?.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            if (!value?.byteLength) continue;
            total += value.byteLength;
            if (total > limit) {
                await reader.cancel().catch(() => {});
                throw new outbound_request_error('response_too_large', `outbound response exceeds ${limit} bytes`);
            }
            chunks.push(value);
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return merged;
}

const is_redirect = (status: number): boolean => status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

export async function guarded_fetch(input: string | URL, init: RequestInit = {}, options: outbound_request_options = {}): Promise<Response> {
    const fetcher = options.fetch ?? fetch;
    const max_redirects = options.max_redirects ?? default_max_redirects;
    const max_response_bytes = options.max_response_bytes ?? default_max_response_bytes;
    const signal = init.signal ?? undefined;
    let url: URL;
    try {
        url = new URL(input);
    } catch {
        throw new outbound_request_error('blocked_url', `outbound URL is invalid: ${String(input)}`);
    }
    const origin = url.origin;
    let method = (init.method ?? 'GET').toUpperCase();
    let headers = new Headers(init.headers);
    let body = init.body;
    let redirects = 0;
    let credentials_stripped = false;
    while (true) {
        await assert_outbound_url(url, options, signal);
        if (credentials_stripped) headers = without_sensitive_headers(headers);
        const response = await fetcher(url.href, { ...init, method, headers, body, redirect: 'manual', signal });
        if (is_redirect(response.status)) {
            const location = response.headers.get('location');
            if (!location) {
                const bytes = await read_limited_body(response, max_response_bytes, signal);
                return buffered_response(response, bytes, url, redirects > 0);
            }
            await response.body?.cancel().catch(() => {});
            if (redirects >= max_redirects) throw new outbound_request_error('too_many_redirects', `outbound request exceeded ${max_redirects} redirects`);
            let next: URL;
            try {
                next = new URL(location, url);
            } catch {
                throw new outbound_request_error('blocked_url', `outbound redirect location is invalid: ${location}`);
            }
            if (next.origin !== origin) {
                credentials_stripped = true;
                headers = without_sensitive_headers(headers);
            }
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                method = 'GET';
                body = undefined;
                headers.delete('content-type');
                headers.delete('content-length');
            }
            redirects++;
            url = next;
            continue;
        }
        const bytes = await read_limited_body(response, max_response_bytes, signal);
        return buffered_response(response, bytes, url, redirects > 0);
    }
}

function buffered_response(original: Response, bytes: Uint8Array, url: URL, redirected: boolean): Response {
    const body = bytes.byteLength ? bytes : null;
    const response = new Response(body, { status: original.status, statusText: original.statusText, headers: original.headers });
    Object.defineProperty(response, 'url', { value: url.href });
    if (redirected) Object.defineProperty(response, 'redirected', { value: true });
    return response;
}
