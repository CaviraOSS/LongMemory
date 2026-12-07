import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { mcp_runtime } from '../runtime.js';
import { manage_memory_schema } from '../schemas/tool_schemas.js';
import { assert_write_allowed, resolve_project } from '../security/permissions.js';
import { run_audited_tool } from './common.js';

export function register_manage_memory_tool(server: McpServer, runtime: mcp_runtime): void {
    server.registerTool('longmemory_manage_memory', {
        description: 'Archive a project memory or dismiss a project contradiction.',
        inputSchema: manage_memory_schema,
        annotations: { readOnlyHint: false, destructiveHint: true },
    }, async (input) => run_audited_tool(runtime, 'longmemory_manage_memory', input, async () => {
        const space = runtime.write_scope(input.space);
        const child = runtime.for_space(space.id);
        assert_write_allowed(child.access, 'longmemory_manage_memory');
        const project_id = child.resolve_project_id(resolve_project(child.access, input.project_id));
        const manager = await child.project(project_id, { create: false });
        if (input.action === 'archive') {
            if (!input.memory_id) throw new Error('memory_id is required');
            await manager.archiveMemory(project_id, input.memory_id);
        } else {
            if (!input.edge_id) throw new Error('edge_id is required');
            await manager.dismissConflict(project_id, input.edge_id);
        }
        return { ok: true, action: input.action, project_id, space: space.id };
    }));
}
