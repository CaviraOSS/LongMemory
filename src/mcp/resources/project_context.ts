/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/mcp/resources/project_context.ts
*  usage : implements the LongMemory project context component
*/

import { ResourceTemplate as resource_template } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpServer as mcp_server_sdk } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { mcp_runtime } from '../runtime.js';
import { project_resource_schema } from '../schemas/resource_schemas.js';
import { asset_access_for, resolve_project } from '../security/permissions.js';
import { json_resource, missing_project_resource, variable } from './common.js';

export function register_project_context_resource(server: mcp_server_sdk, runtime: mcp_runtime): void {
    server.registerResource('longmemory-project-current-context', new resource_template('longmemory://project/{project_id}/current-context', { list: undefined }), {
        description: 'Token-budgeted current project context', mimeType: 'application/json',
    }, async (uri, values) => {
        const parsed = project_resource_schema.parse({ project_id: variable(values, 'project_id') });
        const project_id = resolve_project(runtime.access, parsed.project_id)!;
        const manager = await runtime.find_project(project_id);
        if (!manager) {
            return missing_project_resource(uri, project_id, runtime.space, {
                project_summary: project_id, current_goal: null, hard_constraints: [], relevant_architecture: [],
                relevant_files: [], active_decisions: [], open_tasks: [], known_failures: [], matched_skills: [],
                asset_loadout: null, conflicts: [], suggested_next_steps: [], citations: [],
            });
        }
        return json_resource(uri, {
            project_id,
            ...await manager.getProjectContext(
                project_id, 'current project work', 2048,
                runtime.access.agent_id ?? undefined, runtime.access.framework ?? undefined,
                asset_access_for(runtime.access),
            ),
            space: runtime.space.id,
            space_label: runtime.space.label,
        });
    });
}