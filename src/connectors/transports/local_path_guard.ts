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
*  file  : src/connectors/transports/local_path_guard.ts
*  usage : validates local connector item paths and roots
*/

import { realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { connector_transport_error } from './base.js';

export function validate_relative_path(path: string, source_id: string): void {
    if (!path || path.includes('\0') || /%2f|%5c|%00/i.test(path) || path.includes('\\')
        || /^[a-zA-Z]:/.test(path) || path.startsWith('/')) {
        throw new connector_transport_error('path_escape', `invalid relative path: ${path}`, source_id);
    }
    if (path.split('/').some((segment) => segment === '..')) {
        throw new connector_transport_error('path_escape', `path escapes source root: ${path}`, source_id);
    }
}

const inside_root = (root: string, target: string): boolean => {
    if (target === root) return true;
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return target.startsWith(prefix);
};

export function resolve_within_root(root: string, path: string, source_id: string): string {
    validate_relative_path(path, source_id);
    const target = resolve(root, path);
    if (!inside_root(root, target)) {
        throw new connector_transport_error('path_escape', `path escapes source root: ${path}`, source_id);
    }
    return target;
}

export async function real_path_within_root(real_root: string, target: string, source_id: string): Promise<string> {
    const real = await realpath(target);
    if (!inside_root(real_root, real)) {
        throw new connector_transport_error('path_escape', `path resolves outside source root: ${target}`, source_id);
    }
    return real;
}
