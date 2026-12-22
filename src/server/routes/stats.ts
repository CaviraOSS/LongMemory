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
 *  file  : src/server/routes/stats.ts
 *  usage : reports instance statistics scoped to the authenticated project access
 */

import { permission_context_for } from '../../mcp/security/permissions.js';
import type { route_handler } from '../app.js';

export const stats_route: route_handler = async ({ runtime }) => {
    const permission_context = permission_context_for(runtime.access, { project_id: runtime.resolve_project_id() });
    return { data: await runtime.memory.getStats(permission_context) };
};
