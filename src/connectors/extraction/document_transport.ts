/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/connectors/extraction/document_transport.ts
*  usage : implements the LongMemory document transport component
*/


import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connector_transport, connector_transport_error, type connector_transport_options } from '../transports/base.js';
import { real_path_within_root, resolve_within_root } from '../transports/local_path_guard.js';
import type { source_context, source_document, source_item, source_page, source_query } from '../transports/types.js';
import { detect_content_type, extract_content } from './content_extractor.js';

export type document_transport_options = connector_transport_options & {
    root: string;
    include?: 'all' | 'pdf' | 'documents' | 'media';
    max_file_bytes?: number;
    openai_api_key?: string;
    openai_base_url?: string;
    transcription_model?: string;
    ffmpeg_path?: string;
};

const supported = new Set(['pdf', 'docx', 'html', 'markdown', 'text', 'audio', 'video']);

export class document_transport extends connector_transport {
    readonly id = 'document-files';
    readonly display_name = 'Document and media files';
    readonly capabilities = ['list', 'fetch', 'files'] as const;
    private readonly root: string;
    private real_root = '';
    private readonly include: NonNullable<document_transport_options['include']>;
    private readonly max_file_bytes: number;

    constructor(private readonly options: document_transport_options) {
        super(options);
        this.root = resolve(options.root);
        this.include = options.include ?? 'all';
        this.max_file_bytes = options.max_file_bytes ?? 25 * 1024 * 1024;
    }

    protected async on_connect(context: source_context): Promise<void> {
        context.signal?.throwIfAborted();
        let stat;
        try {
            stat = await lstat(this.root);
        } catch {
            throw new connector_transport_error('invalid_root', `document root is missing: ${this.root}`, this.id);
        }
        if (!stat.isDirectory()) throw new connector_transport_error('invalid_root', `document root is not a directory: ${this.root}`, this.id);
        try {
            this.real_root = await realpath(this.root);
        } catch {
            throw new connector_transport_error('invalid_root', `document root cannot be resolved: ${this.root}`, this.id);
        }
        context.signal?.throwIfAborted();
    }

    protected async list_items(query: source_query, context: source_context): Promise<source_page> {
        const items: source_item[] = [];
        const limit = Math.max(1, query.limit ?? 10_000);
        const offset = query.cursor === undefined || query.cursor === null ? 0 : Number(query.cursor);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new connector_transport_error('invalid_cursor', 'document cursor must be a non-negative integer', this.id);
        let matched = 0;
        const walk = async (directory: string): Promise<void> => {
            if (items.length > limit) return;
            context.signal?.throwIfAborted();
            const entries = await readdir(directory, { withFileTypes: true });
            for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
                context.signal?.throwIfAborted();
                if (items.length > limit) return;
                const full = resolve(directory, entry.name);
                const path = relative(this.root, full).split(sep).join('/');
                if (entry.isDirectory()) {
                    if (!/(^|\/)(\.git|node_modules|dist|build)(\/|$)/.test(path)) await walk(full);
                    continue;
                }
                if (!entry.isFile()) continue;
                let stat;
                try {
                    stat = await lstat(full);
                } catch {
                    continue;
                }
                const type = detect_content_type(entry.name);
                if (!supported.has(type) || stat.size > this.max_file_bytes || !this.matches(type)) continue;
                if (query.search && !path.toLowerCase().includes(query.search.toLowerCase())) continue;
                if (matched++ < offset) continue;
                items.push({ id: path, source: this.id, kind: 'file', name: entry.name, uri: pathToFileURL(full).href, path, mime_type: type, size: stat.size, created_at: stat.birthtime.toISOString(), updated_at: stat.mtime.toISOString(), etag: `${stat.size}:${stat.mtimeMs}`, metadata: { content_type: type } });
            }
        };
        await walk(this.root);
        const more = items.length > limit;
        return { items: items.slice(0, limit), next_cursor: more ? String(offset + limit) : null, total: more ? null : offset + items.length, metadata: { root: this.root, include: this.include } };
    }

    protected async fetch_item(item_id: string, context: source_context): Promise<source_document> {
        context.signal?.throwIfAborted();
        const path = this.safe_path(item_id);
        try {
            await real_path_within_root(this.real_root, path, this.id);
        } catch (error) {
            if (error instanceof connector_transport_error) throw error;
            throw new connector_transport_error('not_file', `document file is unavailable: ${item_id}`, this.id);
        }
        let stat;
        try {
            stat = await lstat(path);
        } catch {
            throw new connector_transport_error('not_file', `document file is unavailable: ${item_id}`, this.id);
        }
        if (stat.isSymbolicLink() || !stat.isFile()) throw new connector_transport_error('not_file', `not a file: ${item_id}`, this.id);
        if (stat.size > this.max_file_bytes) throw new connector_transport_error('file_too_large', `file exceeds ${this.max_file_bytes} bytes: ${item_id}`, this.id);
        context.signal?.throwIfAborted();
        const data = await readFile(path, { signal: context.signal });
        context.signal?.throwIfAborted();
        const content_type = detect_content_type(item_id);
        const extracted = await extract_content({
            data,
            content_type,
            filename: basename(path),
            openai_api_key: this.options.openai_api_key ?? this.credentials.openai_api_key,
            openai_base_url: this.options.openai_base_url,
            transcription_model: this.options.transcription_model,
            ffmpeg_path: this.options.ffmpeg_path,
            fetch: this.options.fetch,
            outbound: this.outbound_options(),
            allow_env_credentials: this.allow_env_credentials,
            signal: context.signal,
            timeout_ms: this.timeout_ms,
        });
        context.signal?.throwIfAborted();
        const checksum = createHash('sha256').update(data).digest('hex');
        const item: source_item = { id: item_id, source: this.id, kind: 'file', name: basename(path), uri: pathToFileURL(path).href, path: item_id, mime_type: content_type, size: stat.size, created_at: stat.birthtime.toISOString(), updated_at: stat.mtime.toISOString(), etag: checksum, metadata: { content_type } };
        return { item, text: extracted.text, data, analysis: null, metadata: { ...extracted.metadata, absolute_path: path, checksum } };
    }

    private matches(type: string): boolean {
        if (this.include === 'all') return true;
        if (this.include === 'pdf') return type === 'pdf';
        if (this.include === 'media') return type === 'audio' || type === 'video';
        return !['audio', 'video'].includes(type);
    }

    private safe_path(path: string): string {
        return resolve_within_root(this.root, path, this.id);
    }
}
