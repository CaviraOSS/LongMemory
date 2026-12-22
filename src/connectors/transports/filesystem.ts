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
*  file  : src/connectors/transports/filesystem.ts
*  usage : implements the LongMemory filesystem component
*/


import { lstat, readFile, readdir, realpath, stat as stat_path } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connector_transport, type connector_transport_options, connector_transport_error } from './base.js';
import { extract_text } from './extractors/file_analysis.js';
import { real_path_within_root, resolve_within_root } from './local_path_guard.js';
import type { source_context, source_document, source_item, source_page, source_query } from './types.js';

export type filesystem_transport_options = connector_transport_options & {
    root: string;
    ignore?: RegExp[];
    max_file_bytes?: number;
    follow_symlinks?: boolean;
};

export class filesystem_transport extends connector_transport {
    readonly id = 'filesystem';
    readonly display_name = 'Local filesystem';
    readonly capabilities = ['list', 'fetch', 'search', 'files'] as const;
    private readonly root: string;
    private real_root = '';
    private readonly ignore: RegExp[];
    private readonly max_file_bytes: number;
    private readonly follow_symlinks: boolean;

    constructor(options: filesystem_transport_options) {
        super(options);
        this.root = resolve(options.root);
        this.ignore = options.ignore ?? [/(^|\/)(\.git|node_modules|dist|build|coverage)(\/|$)/];
        this.max_file_bytes = options.max_file_bytes ?? 10 * 1024 * 1024;
        this.follow_symlinks = options.follow_symlinks ?? false;
    }

    protected async on_connect(context: source_context): Promise<void> {
        context.signal?.throwIfAborted();
        let stat;
        try {
            stat = await lstat(this.root);
        } catch {
            throw new connector_transport_error('invalid_root', `filesystem root is missing: ${this.root}`, this.id);
        }
        if (!stat.isDirectory()) throw new connector_transport_error('invalid_root', `filesystem root is not a directory: ${this.root}`, this.id);
        try {
            this.real_root = await realpath(this.root);
        } catch {
            throw new connector_transport_error('invalid_root', `filesystem root cannot be resolved: ${this.root}`, this.id);
        }
        context.signal?.throwIfAborted();
    }

    protected async list_items(query: source_query, context: source_context): Promise<source_page> {
        const items: source_item[] = [];
        const limit = Math.max(1, query.limit ?? 10_000);
        const offset = query.cursor === undefined || query.cursor === null ? 0 : Number(query.cursor);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new connector_transport_error('invalid_cursor', 'filesystem cursor must be a non-negative integer', this.id);
        let matched = 0;
        const visited = new Set<string>();
        const start = query.path ? resolve_within_root(this.root, query.path, this.id) : this.root;
        try {
            await real_path_within_root(this.real_root, start, this.id);
        } catch (error) {
            if (error instanceof connector_transport_error) throw error;
            throw new connector_transport_error('not_file', `filesystem path is unavailable: ${query.path}`, this.id);
        }
        const walk = async (directory: string): Promise<void> => {
            if (items.length > limit) return;
            context.signal?.throwIfAborted();
            const real_directory = await real_path_within_root(this.real_root, directory, this.id);
            if (visited.has(real_directory)) return;
            visited.add(real_directory);
            const entries = await readdir(directory, { withFileTypes: true });
            for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
                context.signal?.throwIfAborted();
                if (items.length > limit) return;
                const full = resolve(directory, entry.name);
                const path = relative(this.root, full).split(sep).join('/');
                if (this.ignore.some((pattern) => pattern.test(path))) continue;
                if (entry.isSymbolicLink() && !this.follow_symlinks) continue;
                let is_directory = entry.isDirectory();
                let is_file = entry.isFile();
                if (entry.isSymbolicLink()) {
                    let link_stat;
                    try {
                        link_stat = await stat_path(full);
                    } catch {
                        continue;
                    }
                    is_directory = link_stat.isDirectory();
                    is_file = link_stat.isFile();
                    if (!is_directory && !is_file) continue;
                }
                if (is_directory) {
                    if (entry.isSymbolicLink()) {
                        try {
                            await real_path_within_root(this.real_root, full, this.id);
                        } catch {
                            continue;
                        }
                    }
                    await walk(full);
                    continue;
                }
                if (!is_file) continue;
                let stat;
                try {
                    stat = await stat_path(full);
                } catch {
                    continue;
                }
                if (!stat.isFile() || stat.size > this.max_file_bytes) continue;
                if (query.search && !path.toLowerCase().includes(query.search.toLowerCase())) continue;
                if (entry.isSymbolicLink()) {
                    try {
                        await real_path_within_root(this.real_root, full, this.id);
                    } catch {
                        continue;
                    }
                }
                if (matched++ < offset) continue;
                context.signal?.throwIfAborted();
                const checksum = createHash('sha256').update(await readFile(full, { signal: context.signal })).digest('hex');
                items.push({
                    id: path,
                    source: this.id,
                    kind: 'file',
                    name: entry.name,
                    uri: pathToFileURL(full).href,
                    path,
                    mime_type: null,
                    size: stat.size,
                    created_at: stat.birthtime.toISOString(),
                    updated_at: stat.mtime.toISOString(),
                    etag: checksum,
                    metadata: { mode: stat.mode, inode: stat.ino },
                });
            }
        };
        await walk(start);
        const more = items.length > limit;
        return { items: items.slice(0, limit), next_cursor: more ? String(offset + limit) : null, total: more ? null : offset + items.length, metadata: { root: this.root } };
    }

    protected async fetch_item(item_id: string, context: source_context): Promise<source_document> {
        context.signal?.throwIfAborted();
        const path = this.safe_path(item_id);
        let real: string;
        try {
            real = await real_path_within_root(this.real_root, path, this.id);
        } catch (error) {
            if (error instanceof connector_transport_error) throw error;
            throw new connector_transport_error('not_file', `not a file: ${item_id}`, this.id);
        }
        const expected = resolve(this.real_root, relative(this.root, path));
        if (!this.follow_symlinks && real !== expected) {
            throw new connector_transport_error('not_file', `symbolic links are not followed: ${item_id}`, this.id);
        }
        let stat;
        try {
            stat = await stat_path(path);
        } catch {
            throw new connector_transport_error('not_file', `not a file: ${item_id}`, this.id);
        }
        if (!stat.isFile()) throw new connector_transport_error('not_file', `not a file: ${item_id}`, this.id);
        if (stat.size > this.max_file_bytes) throw new connector_transport_error('file_too_large', `file exceeds ${this.max_file_bytes} bytes: ${item_id}`, this.id);
        context.signal?.throwIfAborted();
        const data = await readFile(path, { signal: context.signal });
        context.signal?.throwIfAborted();
        const extracted = extract_text(item_id, data);
        context.signal?.throwIfAborted();
        const item: source_item = {
            id: item_id,
            source: this.id,
            kind: 'file',
            name: basename(path),
            uri: pathToFileURL(path).href,
            path: item_id,
            mime_type: null,
            size: stat.size,
            created_at: stat.birthtime.toISOString(),
            updated_at: stat.mtime.toISOString(),
            etag: extracted.analysis.sha256,
            metadata: { mode: stat.mode, inode: stat.ino },
        };
        return { item, text: extracted.text, data, analysis: extracted.analysis, metadata: { absolute_path: path } };
    }

    private safe_path(path: string): string {
        return resolve_within_root(this.root, path, this.id);
    }
}
