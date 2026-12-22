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
 *  file  : src/stores/sqlite/queries.ts
 *  usage : implements the LongMemory queries component
 */


export const queries = {
    load_node: `SELECT node_id, node_json, content_hash FROM hydro_nodes
        WHERE tenant_id = ? AND user_id = ? AND node_id = ?`,
    load_edge: `SELECT edge_json FROM hydro_edges
        WHERE tenant_id = ? AND user_id = ? AND edge_id = ?`,
    current_truth: `SELECT node_id, node_json, content_hash FROM hydro_nodes
        WHERE tenant_id = @tenant_id AND user_id = @user_id
          AND valid_from <= @at AND (valid_to IS NULL OR valid_to > @at)
          AND (superseded_at IS NULL OR superseded_at > @at)
          AND status = 'active'
          AND (@world_id IS NULL OR world_id = @world_id)
        ORDER BY recorded_at DESC LIMIT @limit`,
    historical_truth: `SELECT node_id, node_json, content_hash FROM hydro_nodes
        WHERE tenant_id = @tenant_id AND user_id = @user_id
          AND valid_from <= @at AND (valid_to IS NULL OR valid_to > @at)
          AND (@world_id IS NULL OR world_id = @world_id)
        ORDER BY valid_from DESC, recorded_at DESC LIMIT @limit`,
    aliases_for_entity: `SELECT alias FROM entity_aliases
        WHERE tenant_id = ? AND user_id = ? AND entity_id = ? ORDER BY normalized_alias`,
    canonical_alias: `SELECT entity_id FROM entity_aliases
        WHERE tenant_id = ? AND user_id = ? AND normalized_alias = ?`,
} as const;

export type { NodeQueryOptions } from '../../core/store.js';