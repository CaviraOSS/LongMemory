/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ / __ `__ / __ / ___/ / / /
*   / /___/ /_/ / / / / /_/ / / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/server/routes/default_permission.ts
*  usage : the permission context an HTTP read gets when it names none, and narrowing for explicit contexts
*/

import type { mcp_runtime } from '../../mcp/runtime.js';
import type { space_descriptor } from '../../control/space_catalog.js';
import { permission_context_for } from '../../mcp/security/permissions.js';
import type { permission_context_input } from '../middleware/errors.js';

// A read without a permission context sees public memories plus the authenticated identity's
// teams, personal-space private memories, approved sources and default project. The project is the
// one a projectless longmemory_ingest writes to, so the HTTP API finds what agents store.
export const default_permission = (runtime: mcp_runtime, space?: space_descriptor): permission_context_input => {
    if (!space) return permission_context_for(runtime.access, { project_id: runtime.resolve_project_id() });
    const child = runtime.for_space(space.id);
    return permission_context_for(child.access, { project_id: child.resolve_project_id() });
};

// An explicit permission context is a filter over the space identity, never a grant: mismatched
// users throw, teams and sources are intersected with the identity, private access follows personal
// ownership, and projects must match the space default. An explicit context without project_ids
// names no project, preserving the historical fail-closed behavior.
export const narrow_permission = (
    runtime: mcp_runtime,
    space: space_descriptor,
    requested: permission_context_input | undefined,
): permission_context_input => {
    const child = runtime.for_space(space.id);
    const project_id = child.resolve_project_id();
    if (!requested) return permission_context_for(child.access, { project_id });
    return permission_context_for(child.access, {
        user_id: requested.user_id,
        project_id,
        project_ids: requested.project_ids ?? [],
        team_ids: requested.team_ids,
        source_ids: requested.source_ids,
        allow_private: requested.allow_private,
        node_allowed: requested.node_allowed,
    });
};
