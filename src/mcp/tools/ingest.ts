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
*  file  : src/mcp/tools/ingest.ts
*  usage : implements the LongMemory ingest component
*/

import type { McpServer as mcp_server_sdk } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { mcp_runtime } from '../runtime.js';
import { ingest_schema } from '../schemas/tool_schemas.js';
import { assert_write_allowed, resolve_project, resolve_user } from '../security/permissions.js';
import { run_audited_tool } from './common.js';

export function register_ingest_tool(server: mcp_server_sdk, runtime: mcp_runtime): void {
    server.registerTool('longmemory_ingest', {
        description: 'Store a memory observation in project_id, or in the default project when it is omitted.',
        inputSchema: ingest_schema,
        annotations: { readOnlyHint: false, destructiveHint: false },
    }, async (input) => run_audited_tool(runtime, 'longmemory_ingest', input, async (audit) => {
        const space = runtime.write_scope(input.space);
        const child = runtime.for_space(space.id);
        assert_write_allowed(child.access, 'longmemory_ingest');
        const user_id = resolve_user(child.access, input.user_id);
        // An omitted project_id resolves to the same default project that longmemory_recall
        // and the other project tools read, so the next recall finds this memory.
        const project_id = child.resolve_project_id(resolve_project(child.access, input.project_id));
        audit.project(project_id);
        const manager = await child.project(project_id, { create: true });
        const memory_id = await manager.ingestProjectEvent(project_id, {
            kind: 'manual_fact', text: input.text, source_type: input.source,
            external_id: input.source_ref, metadata: { memory_type: input.memory_type, source_ref: input.source_ref, mcp_user_id: user_id },
        });
        return { memory_id, project_id, space: space.id, space_label: space.label };
    }));
}