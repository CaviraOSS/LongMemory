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
 *  file  : src/server/routes/worlds.ts
 *  usage : reads worlds scoped to the authenticated project/space access
 */

import { assert_world_readable } from '../../mcp/security/permissions.js';
import type { route_handler } from '../app.js';
import { api_error } from '../middleware/errors.js';

const readable = (access: Parameters<typeof assert_world_readable>[0], world: Parameters<typeof assert_world_readable>[1]): boolean => {
    try {
        assert_world_readable(access, world);
        return true;
    } catch {
        return false;
    }
};

export const worlds_route: route_handler = async ({ runtime, params }) => {
    const data = await runtime.memory.getWorld(params.id);
    if (!data || !readable(runtime.access, data)) throw new api_error(404, 'world_not_found', 'World not found');
    return { data };
};

export const worlds_list_route: route_handler = async ({ runtime, query }) => {
    const zone = query.get('zone');
    if (zone && !['endocortex', 'exocortex', 'mixed'].includes(zone)) throw new api_error(400, 'validation_error', 'zone must be endocortex, exocortex, or mixed');
    const raw_limit = query.get('limit');
    const limit = raw_limit === null ? undefined : Number(raw_limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new api_error(400, 'validation_error', 'limit must be a positive integer');
    const worlds = await runtime.memory.listWorlds({ zone: zone as 'endocortex' | 'exocortex' | 'mixed' | undefined });
    const visible = worlds.filter((world) => readable(runtime.access, world));
    return { data: limit === undefined ? visible : visible.slice(0, limit) };
};
