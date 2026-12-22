/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/server/middleware/request_guard.ts
*  usage : rejects requests whose Host or Origin a local browser page could not legitimately send
*/


import type { IncomingMessage } from 'node:http';
import type { server_config } from '../config.js';
import { is_loopback_host } from '../config.js';
import { api_error } from './errors.js';

const header = (request: IncomingMessage, key: string): string | undefined => {
    const value = request.headers[key];
    return Array.isArray(value) ? value[0] : value;
};

const hostname_of = (value: string): string | null => {
    const raw = value.trim();
    if (!raw) return null;
    try {
        // A Host header has no scheme; an Origin does, so accept both shapes.
        return new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.replace(/^\[|\]$/g, '').toLowerCase() || null;
    } catch {
        return null;
    }
};

const allowed_hostnames = (config: server_config): Set<string> => {
    const names = new Set(['localhost', '127.0.0.1', '::1']);
    const bound = hostname_of(config.host);
    if (bound && bound !== '0.0.0.0' && bound !== '::') names.add(bound);
    for (const origin of config.allowed_origins) {
        if (origin === '*') continue;
        const name = hostname_of(origin);
        if (name) names.add(name);
    }
    return names;
};

const origin_allowed = (origin: string, host: string | undefined, config: server_config): boolean => {
    if (config.allowed_origins.includes('*')) return true;
    if (config.allowed_origins.includes(origin)) return true;
    const name = hostname_of(origin);
    if (!name) return false;
    // A page served from loopback may call a loopback-bound server; a page on any other origin
    // must be listed in LONGMEMORY_ALLOWED_ORIGINS.
    if (is_loopback_host(name)) return true;
    return host !== undefined && hostname_of(host) === name;
};

export function assert_request_claims(request: IncomingMessage, config: server_config): void {
    const host = header(request, 'host');
    const name = host ? hostname_of(host) : null;
    if (!name || !allowed_hostnames(config).has(name)) {
        throw new api_error(403, 'invalid_host', 'The request Host is not served by this LongMemory instance');
    }
    const origin = header(request, 'origin');
    if (origin === undefined) return;
    if (!origin_allowed(origin, host, config)) {
        throw new api_error(403, 'invalid_origin', 'The request Origin is not allowed to call this LongMemory instance');
    }
}
