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
 *  file  : src/server/middleware/errors.ts
 *  usage : implements the LongMemory errors component
 */


import { control_error } from '../../control/errors.js';
import type { HydroNode } from '../../core/types/hydro_node.js';
import { IngestTransactionError } from '../../core/engine/ingest_transaction.js';
import { not_found_error, permission_error } from '../../mcp/security/errors.js';

export class api_error extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly details?: unknown,
    ) {
        super(message);
    }
}

export type clean_api_error = {
    status: number;
    body: { code: string; message: string; details?: unknown };
};

export function clean_error(error: unknown): clean_api_error {
    // Unwrap ingest transaction wrappers so typed and validation errors map to their HTTP status.
    const seen = new Set<unknown>();
    let cause = error;
    while (cause && typeof cause === 'object' && 'cause' in cause && !seen.has(cause)) {
        seen.add(cause);
        const next = (cause as { cause?: unknown }).cause;
        if (!(cause instanceof IngestTransactionError)) break;
        cause = next;
    }
    if (cause instanceof Error && (cause as Error & { code?: string }).code === 'SQLITE_CONSTRAINT_TRIGGER' && /^(memory|embedding) quota exceeded$/.test(cause.message)) {
        return { status: 429, body: { code: 'quota_exceeded', message: cause.message } };
    }
    if (cause instanceof Error && cause.message.startsWith('invalid contract:')) {
        return { status: 400, body: { code: 'validation_error', message: cause.message } };
    }
    if (cause instanceof permission_error) {
        return { status: 403, body: { code: cause.code, message: cause.message } };
    }
    if (cause instanceof not_found_error) {
        return { status: 404, body: { code: cause.code, message: cause.message } };
    }
    if (error instanceof control_error) {
        return { status: error.status, body: { code: error.code, message: error.message } };
    }
    if (error instanceof api_error) {
        return {
            status: error.status,
            body: {
                code: error.code,
                message: error.message,
                ...(error.details === undefined ? {} : { details: error.details }),
            },
        };
    }
    return { status: 500, body: { code: 'internal_error', message: 'An internal error occurred' } };
}

export function expect_record(value: unknown, name = 'body'): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new api_error(400, 'validation_error', `${name} must be a JSON object`);
    return value as Record<string, unknown>;
}

export function required_string(value: Record<string, unknown>, key: string): string {
    const item = value[key];
    if (typeof item !== 'string' || !item.trim()) throw new api_error(400, 'validation_error', `${key} is required`);
    return item;
}

export function optional_string(value: Record<string, unknown>, key: string): void {
    if (value[key] !== undefined && typeof value[key] !== 'string') throw new api_error(400, 'validation_error', `${key} must be a string`);
}

export function optional_number(value: Record<string, unknown>, key: string, nullable = false): void {
    const item = value[key];
    if (item === undefined || (nullable && item === null)) return;
    if (typeof item !== 'number' || !Number.isFinite(item)) throw new api_error(400, 'validation_error', `${key} must be a finite number`);
}

export function optional_boolean(value: Record<string, unknown>, key: string): void {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new api_error(400, 'validation_error', `${key} must be a boolean`);
}

export function optional_array(value: Record<string, unknown>, key: string, kind?: 'string' | 'number'): void {
    const item = value[key];
    if (item === undefined || item === null) return;
    if (!Array.isArray(item) || (kind && item.some((entry) => typeof entry !== kind))) {
        throw new api_error(400, 'validation_error', `${key} must be an array${kind ? ` of ${kind}s` : ''}`);
    }
}

export function optional_record(value: Record<string, unknown>, key: string): void {
    const item = value[key];
    if (item === undefined) return;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new api_error(400, 'validation_error', `${key} must be an object`);
}

export type permission_context_input = {
    user_id?: string;
    team_ids?: string[];
    project_ids?: string[];
    source_ids?: string[];
    allow_private?: boolean;
    node_allowed?: (node: HydroNode) => boolean;
};

export function optional_permission_context(value: Record<string, unknown>, key = 'permission_context'): permission_context_input | undefined {
    optional_record(value, key);
    const item = value[key] as Record<string, unknown> | undefined;
    if (item === undefined) return undefined;
    const supported = new Set(['user_id', 'team_ids', 'project_ids', 'source_ids', 'allow_private']);
    for (const field of Object.keys(item)) {
        if (!supported.has(field)) throw new api_error(400, 'validation_error', `${key}.${field} is not supported`);
    }
    optional_string(item, 'user_id');
    optional_array(item, 'team_ids', 'string');
    optional_array(item, 'project_ids', 'string');
    optional_array(item, 'source_ids', 'string');
    optional_boolean(item, 'allow_private');
    return item as permission_context_input;
}
