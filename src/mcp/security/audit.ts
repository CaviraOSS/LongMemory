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
 *  file  : src/mcp/security/audit.ts
 *  usage : implements the LongMemory audit component
 */


import { appendFile, chmod, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { mcp_tool_name } from './tool_allowlist.js';

export type mcp_audit_entry = {
    id: string;
    tool: mcp_tool_name;
    user_id: string;
    project_id: string | null;
    space: string;
    outcome: 'allowed' | 'denied' | 'error';
    dry_run: boolean | null;
    started_at: number;
    completed_at: number;
    duration_ms: number;
    error: string | null;
};

export type mcp_audit_log_options = {
    tenant_id?: string;
    max_entries?: number;
    max_queue?: number;
    max_file_bytes?: number;
};

const directory_mode = 0o700;
const file_mode = 0o600;
const safe_part = (value: string): string => encodeURIComponent(value || 'default').replace(/[^A-Za-z0-9._%-]/g, '_') || 'default';

type write_job = { base: string; tenant: string; space: string; line: string };

export class mcp_audit_log {
    private readonly values: mcp_audit_entry[] = [];
    private readonly max_entries: number;
    private readonly max_queue: number;
    private readonly max_file_bytes: number;
    private readonly tenant_id: string;
    private readonly pending: write_job[] = [];
    private readonly bytes = new Map<string, number>();
    private readonly prepared = new Set<string>();
    private sequence = 0;
    private writing = false;
    private dropped = 0;
    private waiters: Array<() => void> = [];

    constructor(private readonly path: string | null = null, options: mcp_audit_log_options = {}) {
        this.max_entries = Math.max(1, options.max_entries ?? 1000);
        this.max_queue = Math.max(1, options.max_queue ?? 2048);
        this.max_file_bytes = Math.max(1024, options.max_file_bytes ?? 5 * 1024 * 1024);
        this.tenant_id = options.tenant_id ?? 'default';
    }

    record(entry: Omit<mcp_audit_entry, 'id' | 'duration_ms'>): mcp_audit_entry {
        const value: mcp_audit_entry = {
            ...entry,
            id: `mcp-audit:${entry.started_at}:${++this.sequence}`,
            duration_ms: Math.max(0, entry.completed_at - entry.started_at),
        };
        this.values.push(value);
        while (this.values.length > this.max_entries) this.values.shift();
        if (this.path) {
            if (this.pending.length >= this.max_queue) {
                this.pending.shift();
                this.dropped++;
            }
            this.pending.push({
                base: this.path,
                tenant: safe_part(this.tenant_id),
                space: safe_part(entry.space),
                line: `${JSON.stringify(value)}\n`,
            });
            void this.drain();
        }
        return value;
    }

    entries(): readonly mcp_audit_entry[] {
        return [...this.values];
    }

    dropped_entries(): number {
        return this.dropped;
    }

    // Resolves when the queued writes have been handed to the filesystem.
    async flush(): Promise<void> {
        if (!this.writing && this.pending.length === 0) return;
        await new Promise<void>((resolve) => this.waiters.push(resolve));
    }

    private file_for(job: write_job): { base_dir: string; tenant_dir: string; file: string } {
        const base_dir = `${job.base}.d`;
        const tenant_dir = join(base_dir, job.tenant);
        return { base_dir, tenant_dir, file: join(tenant_dir, `${job.space}.jsonl`) };
    }

    private async prepare(base_dir: string, tenant_dir: string, file: string): Promise<void> {
        if (this.prepared.has(file)) return;
        await mkdir(base_dir, { recursive: true, mode: directory_mode });
        await chmod(base_dir, directory_mode).catch(() => undefined);
        await mkdir(tenant_dir, { recursive: true, mode: directory_mode });
        await chmod(tenant_dir, directory_mode).catch(() => undefined);
        await appendFile(file, '', { encoding: 'utf8', mode: file_mode });
        await chmod(file, file_mode).catch(() => undefined);
        this.prepared.add(file);
    }

    private async write(job: write_job): Promise<void> {
        const paths = this.file_for(job);
        await this.prepare(paths.base_dir, paths.tenant_dir, paths.file);
        const length = Buffer.byteLength(job.line, 'utf8');
        let size = this.bytes.get(paths.file) ?? 0;
        if (size > 0 && size + length > this.max_file_bytes) {
            await rename(paths.file, `${paths.file}.1`).catch(() => undefined);
            size = 0;
            await this.prepare(paths.base_dir, paths.tenant_dir, paths.file);
        }
        await appendFile(paths.file, job.line, { encoding: 'utf8', mode: file_mode });
        await chmod(paths.file, file_mode).catch(() => undefined);
        this.bytes.set(paths.file, size + length);
    }

    private async drain(): Promise<void> {
        if (this.writing) return;
        this.writing = true;
        try {
            while (this.pending.length) {
                const job = this.pending.shift()!;
                try {
                    await this.write(job);
                } catch {
                    // Audit persistence must not fail the tool request; the ring buffer keeps the record.
                }
            }
        } finally {
            this.writing = false;
            if (this.pending.length) {
                void this.drain();
                return;
            }
            const waiters = this.waiters;
            this.waiters = [];
            for (const resolve of waiters) resolve();
        }
    }
}
