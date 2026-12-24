/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ / __ `__ / __ / ___/ / / /
*   / /___/ /_/ / / / / /_/ / / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2022  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/mcp/tools/recall.ts
*  usage : implements the LongMemory recall component
*/

import type { McpServer as mcp_server_sdk } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { mcp_runtime } from '../runtime.js';
import { recall_schema } from '../schemas/tool_schemas.js';
import { recall_permission, resolve_project } from '../security/permissions.js';
import { includes_vectors, run_audited_tool } from './common.js';
import { empty_recall, map_bounded, read_scopes, merge_scoped_recall, per_space_budget, scoped_project } from './read_scope.js';
import { recall_entry, recall_k, shape_recall } from './recall_shape.js';

export { recall_k } from './recall_shape.js';

const all_space_concurrency = 4;

export function register_recall_tool(server: mcp_server_sdk, runtime: mcp_runtime): void {
    server.registerTool('longmemory_recall', {
        description: 'Recall memory as budgeted context and concise hits. Use k to limit hits and verbose for full diagnostics; recall gates always apply.',
        inputSchema: recall_schema,
        annotations: { readOnlyHint: true, idempotentHint: true },
    }, async (input) => run_audited_tool(runtime, 'longmemory_recall', input, async () => {
        const scopes = read_scopes(runtime, input.space);
        const budget = input.token_budget ?? 256;
        const full_records = includes_vectors(input);
        const verbose = Boolean(input.verbose);
        if (scopes === 'all') {
            const scoped_budget = per_space_budget(budget, runtime.spaces.length);
            // Apply k inside each space to bound per-space recall work; merge_scoped_recall
            // applies k again after merging so the combined result honors k across spaces.
            const scoped_k = input.k ?? (verbose ? undefined : recall_k(scoped_budget));
            const results = await map_bounded(runtime.spaces, all_space_concurrency, async (space) => {
                const child = runtime.for_space(space.id);
                try {
                    const project_id = child.resolve_project_id(resolve_project(child.access, input.project_id));
                    const project = await scoped_project(child, project_id);
                    if (project === null) {
                        return { space: space.id, space_label: space.label, project_missing: true, ...empty_recall(scoped_budget) };
                    }
                    const world_id = project.getProject(project_id).root_world_id;
                    const result = await child.memory.recall({
                        text: input.query,
                        mode: input.mode,
                        token_budget: scoped_budget,
                        k: scoped_k,
                        world_id,
                        permission_context: recall_permission(child.access, input.user_id, project_id),
                    });
                    return recall_entry(space, shape_recall(result, scoped_budget, full_records, input.k, verbose));
                } catch (error) {
                    // One inaccessible or damaged partition must not hide the other spaces' results.
                    return {
                        space: space.id,
                        space_label: space.label,
                        project_missing: false,
                        error: error instanceof Error ? error.message : String(error),
                        ...empty_recall(scoped_budget),
                    };
                }
            });
            return merge_scoped_recall(results, budget, { k: input.k, verbose });
        }

        const space = scopes[0];
        const child = runtime.for_space(space.id);
        const project_id = child.resolve_project_id(resolve_project(child.access, input.project_id));
        const project = await scoped_project(child, project_id);
        if (project === null) {
            return { project_id, space: space.id, space_label: space.label, project_missing: true, ...empty_recall(budget) };
        }

        const world_id = project.getProject(project_id).root_world_id;
        const limit = input.k ?? (verbose ? undefined : recall_k(budget));
        const result = await child.memory.recall({
            text: input.query,
            mode: input.mode,
            token_budget: budget,
            k: limit,
            world_id,
            permission_context: recall_permission(child.access, input.user_id, project_id),
        });
        return {
            ...shape_recall(result, budget, full_records, input.k, verbose),
            space: space.id,
            space_label: space.label,
        };
    }));
}
