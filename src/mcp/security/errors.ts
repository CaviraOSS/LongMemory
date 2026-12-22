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
 *  file  : src/mcp/security/errors.ts
 *  usage : re-exports shared typed permission and not-found errors for MCP/server imports
 */

// Keep this module a pure re-export so MCP/server imports and core imports see one class identity.
export {
    is_not_found_error,
    is_permission_error,
    not_found_error,
    permission_error,
    type permission_error_code,
} from '../../core/errors.js';
