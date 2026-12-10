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
 *  file  : src/server/routes/explain.ts
 *  usage : explains one memory in the requested or first matching space
 */


import type { route_handler } from '../app.js';
import { api_error } from '../middleware/errors.js';
import { can_access_node } from '../../core/recall/mode_gates.js';

export const explain_route: route_handler = async ({ params, query, runtime, header_space, identity, config }) => {
    const requested = query.get('space') ?? header_space ?? undefined;
    const scopes = runtime.read_scopes(requested);
    const spaces = scopes === 'all' ? runtime.spaces : scopes;
    for (const space of spaces) {
        const child = runtime.for_space(space.id);
        const data = await child.memory.explain(params.id);
        if (!data.node) continue;
        if (!config.control_db_path) return { data: { ...data, space: space.id, space_label: space.label } };
        const context = { now: Date.now(), permission_context: { user_id: identity.user_id, team_ids: identity.teams.map((team) => team.team_id), project_ids: [child.resolve_project_id()], allow_private: space.id === 'personal' } };
        if (!can_access_node(data.node, context).allowed) continue;
        const readable = async (id: string) => {
            const endpoint = (await child.memory.explain(id)).node;
            return !!endpoint && can_access_node(endpoint, context).allowed;
        };
        const incoming_edges = (await Promise.all(data.incoming_edges.map(async (edge) => await readable(edge.from) ? edge : null))).filter((edge) => edge !== null);
        const outgoing_edges = (await Promise.all(data.outgoing_edges.map(async (edge) => await readable(edge.to) ? edge : null))).filter((edge) => edge !== null);
        return { data: { ...data, incoming_edges, outgoing_edges, ingest: null, space: space.id, space_label: space.label } };
    }
    throw new api_error(404, 'memory_not_found', 'Memory not found');
};
