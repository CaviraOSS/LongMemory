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
 *  file  : src/mcp/tools/common.ts
 *  usage : implements the LongMemory common component
 */


import type { CallToolResult as call_tool_result } from '@modelcontextprotocol/sdk/types.js';
import type { mcp_runtime } from '../runtime.js';
import { assert_tool_allowed } from '../security/permissions.js';
import { permission_error } from '../security/errors.js';
import type { mcp_tool_name } from '../security/tool_allowlist.js';

// Raw embedding vectors are not useful to an MCP client (similarity is already
// exposed via score/breakdown) and can be thousands of tokens per node, repeated
// across every place a node is nested in a response. Hidden by default.
const strip_vectors_replacer = (key: string, value: unknown) => key === 'vectors' ? undefined : value;

const include_vectors_by_default = (env: NodeJS.ProcessEnv = process.env) => {
    const raw = env.LONGMEMORY_MCP_INCLUDE_VECTORS?.trim().toLowerCase();
    return raw === 'true' || raw === '1';
};

// Whether a tool call's reply includes vectors: its include_vectors input, else the server default.
export const includes_vectors = (input: Record<string, unknown>): boolean =>
    typeof input.include_vectors === 'boolean' ? input.include_vectors : include_vectors_by_default();

export const json_tool_result = (value: unknown, include_vectors: boolean): call_tool_result => {
    const text = JSON.stringify(value, include_vectors ? undefined : strip_vectors_replacer);
    // No tool declares an outputSchema, so structuredContent would only ever be an
    // unvalidated duplicate of content[].text; omit it rather than double every response.
    return { content: [{ type: 'text', text }] };
};

// Lets an audited operation name the project it acted on when it resolved one itself, such as
// the default project an omitted project_id stands for; otherwise the entry records the input's.
export type audit_scope = { project(project_id: string): void };

export async function run_audited_tool(
    runtime: mcp_runtime,
    tool: mcp_tool_name,
    input: Record<string, unknown>,
    operation: (audit: audit_scope) => Promise<unknown>,
): Promise<call_tool_result> {
    const started_at = Date.now();
    let project_id = typeof input.project_id === 'string' ? input.project_id : runtime.access.project_id;
    const audit: audit_scope = { project: (resolved) => { project_id = resolved; } };
    const record = (outcome: 'allowed' | 'denied' | 'error', error: string | null) => runtime.audit.record({
        tool, user_id: runtime.access.user_id,
        project_id,
        space: typeof input.space === 'string' ? input.space : runtime.requested_space ?? runtime.space_id,
        outcome, dry_run: typeof input.dry_run === 'boolean' ? input.dry_run : null,
        started_at, completed_at: Date.now(), error,
    });
    try {
        assert_tool_allowed(runtime.access, tool);
        if (typeof input.task_id === 'string' && input.task_id !== runtime.access.task_id) {
            throw new permission_error('permission_denied', `permission denied for task: ${input.task_id}`);
        }
        const value = await operation(audit);
        record('allowed', null);
        return json_tool_result(value, includes_vectors(input));
    } catch (error) {
        // Audit entries store an error category, not raw messages, which can carry store or prompt text.
        const code = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code
            : null;
        const denied = error instanceof permission_error || code === 'permission_denied' || code === 'tool_not_allowed' || code === 'read_only' || code === 'space_forbidden';
        record(denied ? 'denied' : 'error', code ?? (error instanceof Error ? error.name : null));
        throw error;
    }
}