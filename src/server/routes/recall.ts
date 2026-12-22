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
*  file  : src/server/routes/recall.ts
*  usage : recalls memory in one space or merges every accessible space
*/


import type { public_recall_query, recall_mode } from '../../core/create_memory.js';
import type { space_descriptor } from '../../control/space_catalog.js';
import { merge_scoped_recall, map_bounded, per_space_budget } from '../../mcp/tools/read_scope.js';
import { empty_recall } from '../../mcp/tools/read_scope.js';
import { recall_entry, rest_recall_k, shape_recall, strip_vectors } from '../../mcp/tools/recall_shape.js';
import type { permission_context_input } from '../middleware/errors.js';
import type { route_handler } from '../app.js';
import { narrow_permission } from './default_permission.js';
import { api_error, expect_record, optional_array, optional_boolean, optional_number, optional_permission_context, optional_string, required_string } from '../middleware/errors.js';

const modes: recall_mode[] = ['strict', 'historical', 'associative', 'world_grounded'];
const all_space_concurrency = 4;

export const recall_route: route_handler = async ({ body, runtime, header_space }) => {
    const input = expect_record(body);
    required_string(input, 'text');
    optional_string(input, 'space');
    const mode = required_string(input, 'mode') as recall_mode;
    if (!modes.includes(mode)) throw new api_error(400, 'validation_error', `mode must be one of: ${modes.join(', ')}`);
    optional_string(input, 'world_id');
    for (const key of ['now', 'at', 'valid_time', 'recorded_time', 'k', 'token_budget', 'min_confidence', 'min_freshness', 'min_source_reliability', 'grounding_threshold']) optional_number(input, key);
    optional_array(input, 'entity_names', 'string');
    optional_array(input, 'vector', 'number');
    optional_boolean(input, 'include_records');
    optional_boolean(input, 'include_vectors');
    if (input.k !== undefined && (!Number.isInteger(input.k) || (input.k as number) < 1)) {
        throw new api_error(400, 'validation_error', 'k must be a positive integer');
    }
    const permission_context = optional_permission_context(input);
    const requested = (typeof input.space === 'string' ? input.space : header_space) ?? undefined;
    const budget = typeof input.token_budget === 'number' ? input.token_budget : 256;
    const include_vectors = input.include_vectors === true;
    const full_records = input.include_records === true || include_vectors;
    const { space: _space, permission_context: _permission, include_records: _records, include_vectors: _vectors, ...query } = input;
    void _space;
    void _permission;
    void _records;
    void _vectors;

    const scopes = runtime.read_scopes(requested);
    const run_space = async (space: space_descriptor, space_budget: number) => {
        const child = runtime.for_space(space.id);
        const result = await child.memory.recall({
            ...query,
            token_budget: space_budget,
            k: rest_recall_k(space_budget, typeof input.k === 'number' ? input.k : undefined),
            permission_context: narrow_permission(runtime, space, permission_context),
        } as unknown as public_recall_query);
        const shaped = shape_recall(result, space_budget, full_records);
        return include_vectors ? shaped : strip_vectors(shaped) as typeof shaped;
    };

    if (scopes === 'all') {
        const scoped_budget = per_space_budget(budget, runtime.spaces.length);
        const results = await map_bounded(runtime.spaces, all_space_concurrency, async (space) => {
            try {
                return recall_entry(space, await run_space(space, scoped_budget));
            } catch (error) {
                return {
                    space: space.id, space_label: space.label, project_missing: false,
                    error: error instanceof Error ? error.message : String(error),
                    ...empty_recall(scoped_budget),
                };
            }
        });
        return { data: merge_scoped_recall(results, budget) };
    }

    const space = scopes[0];
    const shaped = await run_space(space, budget);
    return { data: { ...shaped, space: space.id, space_label: space.label } };
};
