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
 *  file  : src/connectors/transports/base.ts
 *  usage : implements the LongMemory base component
 */


import type { source_adapter, source_capability, source_context, source_credentials, source_document, source_page, source_query } from './types.js';
import { guarded_fetch, type outbound_request_options } from './outbound_guard.js';

export class connector_transport_error extends Error {
    constructor(readonly code: string, message: string, readonly source_id: string, readonly status: number | null = null, readonly retryable = false) {
        super(message);
    }
}

export type connector_transport_options = {
    max_retries?: number;
    requests_per_second?: number;
    retry_base_ms?: number;
    timeout_ms?: number;
    fetch?: typeof fetch;
    outbound?: outbound_request_options;
    allow_env_credentials?: boolean;
};

export abstract class connector_transport implements source_adapter {
    abstract readonly id: string;
    abstract readonly display_name: string;
    abstract readonly capabilities: readonly source_capability[];
    protected credentials: source_credentials = {};
    protected connected = false;
    protected readonly fetcher: typeof fetch;
    protected readonly max_retries: number;
    protected readonly retry_base_ms: number;
    protected readonly timeout_ms: number;
    protected readonly outbound: outbound_request_options;
    protected readonly allow_env_credentials: boolean;
    private readonly interval_ms: number;
    private next_request_at = 0;

    constructor(options: connector_transport_options = {}) {
        this.fetcher = options.fetch ?? options.outbound?.fetch ?? fetch;
        this.outbound = { ...options.outbound, fetch: this.fetcher };
        this.allow_env_credentials = options.allow_env_credentials !== false;
        this.max_retries = options.max_retries ?? 3;
        this.retry_base_ms = options.retry_base_ms ?? 250;
        this.timeout_ms = options.timeout_ms ?? 30_000;
        this.interval_ms = 1_000 / Math.max(0.1, options.requests_per_second ?? 10);
    }

    protected outbound_options(): outbound_request_options {
        return this.outbound;
    }

    async connect(credentials: source_credentials = {}, context: source_context = {}): Promise<void> {
        context.signal?.throwIfAborted();
        this.credentials = { ...credentials };
        await this.on_connect(context);
        context.signal?.throwIfAborted();
        this.connected = true;
    }

    async disconnect(): Promise<void> {
        await this.on_disconnect();
        this.connected = false;
        this.credentials = {};
    }

    async list(query: source_query = {}, context: source_context = {}): Promise<source_page> {
        await this.ensure_connected(context);
        return this.with_retry(() => this.list_items(query, context), context);
    }

    async fetch(item_id: string, context: source_context = {}): Promise<source_document> {
        await this.ensure_connected(context);
        return this.with_retry(() => this.fetch_item(item_id, context), context);
    }

    protected async on_connect(_context: source_context): Promise<void> {}
    protected async on_disconnect(): Promise<void> {}
    protected abstract list_items(query: source_query, context: source_context): Promise<source_page>;
    protected abstract fetch_item(item_id: string, context: source_context): Promise<source_document>;

    protected async request(url: string | URL, init: RequestInit = {}, context: source_context = {}): Promise<Response> {
        await this.throttle(context.signal);
        context.signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(this.timeout_ms);
        const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
        let response: Response;
        try {
            response = await guarded_fetch(url, { ...init, signal }, this.outbound);
        } catch (error) {
            if (context.signal?.aborted) throw context.signal.reason ?? error;
            if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
                throw new connector_transport_error('timeout', `request timed out after ${this.timeout_ms}ms`, this.id, null, true);
            }
            throw error;
        }
        if (response.ok || response.status === 304) return response;
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        const detail = (await response.text()).slice(0, 1_000);
        throw new connector_transport_error('http_error', `${response.status} ${response.statusText}${detail ? `: ${detail}` : ''}`, this.id, response.status, retryable);
    }

    protected credential(name: string, env_names: readonly string[] = []): string | undefined {
        if (this.credentials[name] !== undefined) return this.credentials[name];
        if (!this.allow_env_credentials) return undefined;
        return env_names.map((key) => process.env[key]).find((value) => value !== undefined);
    }

    private async ensure_connected(context: source_context): Promise<void> {
        if (!this.connected) await this.connect({}, context);
    }

    private async throttle(signal?: AbortSignal): Promise<void> {
        signal?.throwIfAborted();
        const now = Date.now();
        const delay = Math.max(0, this.next_request_at - now);
        this.next_request_at = Math.max(now, this.next_request_at) + this.interval_ms;
        if (!delay) return;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => { cleanup(); resolve(); }, delay);
            const on_abort = () => { cleanup(); reject(signal?.reason); };
            const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', on_abort); };
            signal?.addEventListener('abort', on_abort, { once: true });
        });
    }

    private async with_retry<T>(operation: () => Promise<T>, context: source_context): Promise<T> {
        let last: unknown;
        for (let attempt = 0; attempt <= this.max_retries; attempt++) {
            context.signal?.throwIfAborted();
            try {
                return await operation();
            } catch (error) {
                if (context.signal?.aborted) throw context.signal.reason ?? error;
                if (error instanceof Error && error.name === 'AbortError') throw error;
                last = error;
                const retryable = error instanceof connector_transport_error && error.retryable;
                if (!retryable || attempt === this.max_retries) throw error;
                const delay = this.retry_base_ms * 2 ** attempt + Math.floor(Math.random() * 50);
                await this.sleep(delay, context.signal);
            }
        }
        context.signal?.throwIfAborted();
        throw last;
    }

    private async sleep(delay: number, signal?: AbortSignal): Promise<void> {
        signal?.throwIfAborted();
        if (!delay) return;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => { cleanup(); resolve(); }, delay);
            const on_abort = () => { cleanup(); reject(signal?.reason); };
            const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', on_abort); };
            signal?.addEventListener('abort', on_abort, { once: true });
        });
    }
}