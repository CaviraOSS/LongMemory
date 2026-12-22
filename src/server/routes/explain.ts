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
*  file  : src/server/routes/explain.ts
*  usage : explains one memory in the requested or first matching space
*/


import type { route_handler } from '../app.js';
import { api_error } from '../middleware/errors.js';
import { assert_node_readable } from '../../mcp/security/permissions.js';
import { strip_vectors } from '../../mcp/tools/recall_shape.js';

const readable = (access: Parameters<typeof assert_node_readable>[0], node: Parameters<typeof assert_node_readable>[1]): boolean => {
    try {
        assert_node_readable(access, node);
        return true;
    } catch {
        return false;
    }
};

export const explain_route: route_handler = async ({ params, query, runtime, header_space }) => {
    const requested = query.get('space') ?? header_space ?? undefined;
    const scopes = runtime.read_scopes(requested);
    const spaces = scopes === 'all' ? runtime.spaces : scopes;
    for (const space of spaces) {
        const child = runtime.for_space(space.id);
        const data = await child.memory.explain(params.id);
        if (!data.node) continue;
        if (!readable(child.access, data.node)) continue;
        const cache = new Map<string, boolean>([[data.node.id, true]]);
        const endpoint_readable = async (id: string): Promise<boolean> => {
            const cached = cache.get(id);
            if (cached !== undefined) return cached;
            const node = await child.memory.loadNode(id);
            const allowed = node !== null && readable(child.access, node);
            cache.set(id, allowed);
            return allowed;
        };
        const incoming_edges = (await Promise.all(data.incoming_edges.map(async (edge) => await endpoint_readable(edge.from) ? edge : null)))
            .filter((edge) => edge !== null);
        const outgoing_edges = (await Promise.all(data.outgoing_edges.map(async (edge) => await endpoint_readable(edge.to) ? edge : null)))
            .filter((edge) => edge !== null);
        return { data: strip_vectors({ ...data, incoming_edges, outgoing_edges, ingest: null, space: space.id, space_label: space.label }) as typeof data };
    }
    throw new api_error(404, 'memory_not_found', 'Memory not found');
};
