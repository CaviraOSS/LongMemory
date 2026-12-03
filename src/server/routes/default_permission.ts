/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/server/routes/default_permission.ts
 *  usage : the permission context an HTTP read gets when it names none
 */

import type { mcp_runtime } from '../../mcp/runtime.js';
import type { permission_context_input } from '../middleware/errors.js';

// A read without a permission context sees public memories and the server's default project, the
// one a projectless longmemory_ingest writes to and longmemory_recall reads, so the HTTP API finds
// what agents store. An explicit context replaces this default rather than adding to it.
export const default_permission = (runtime: mcp_runtime): permission_context_input => ({
    project_ids: [runtime.resolve_project_id()],
});
