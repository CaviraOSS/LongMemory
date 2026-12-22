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
 *  file  : src/core/errors.ts
 *  usage : typed permission and not-found errors shared across core, MCP and HTTP entry points
 */

export type permission_error_code = 'permission_denied' | 'tool_not_allowed' | 'read_only';

export class permission_error extends Error {
    constructor(readonly code: permission_error_code, message: string) {
        super(message);
        this.name = 'permission_error';
    }
}

export class not_found_error extends Error {
    readonly code = 'not_found';
    constructor(message: string) {
        super(message);
        this.name = 'not_found_error';
    }
}

export function is_permission_error(error: unknown): error is permission_error {
    return error instanceof permission_error;
}

export function is_not_found_error(error: unknown): error is not_found_error {
    return error instanceof not_found_error;
}
