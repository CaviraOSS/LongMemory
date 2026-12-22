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
 *  file  : src/mcp/security/edge_filter.ts
 *  usage : filters graph edges to nodes the current access may read
 */

import type { long_memory, memory_explanation } from '../../core/create_memory.js';
import type { mcp_access } from './permissions.js';
import { assert_node_readable } from './permissions.js';

// An edge is evidence only when both endpoints are readable; the explained node is assumed to have
// been checked already. Missing nodes fail closed.
export async function filter_readable_edges(
    access: mcp_access,
    memory: Pick<long_memory, 'loadNode'>,
    explanation: memory_explanation,
): Promise<memory_explanation> {
    if (!explanation.node) return explanation;
    const readable = new Map<string, boolean>();
    const can_read = async (node_id: string): Promise<boolean> => {
        const cached = readable.get(node_id);
        if (cached !== undefined) return cached;
        const node = await memory.loadNode(node_id);
        let allowed = false;
        if (node) {
            try {
                assert_node_readable(access, node);
                allowed = true;
            } catch {
                allowed = false;
            }
        }
        readable.set(node_id, allowed);
        return allowed;
    };
    const keep = async (edges: memory_explanation['incoming_edges']) => {
        const kept: memory_explanation['incoming_edges'] = [];
        for (const edge of edges) {
            if (await can_read(edge.from) && await can_read(edge.to)) kept.push(edge);
        }
        return kept;
    };
    return {
        ...explanation,
        incoming_edges: await keep(explanation.incoming_edges),
        outgoing_edges: await keep(explanation.outgoing_edges),
    };
}
