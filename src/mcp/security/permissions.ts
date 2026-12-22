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
 *  file  : src/mcp/security/permissions.ts
 *  usage : implements the LongMemory permissions component
 */


import type { GateContext } from '../../core/types/recall_mode.js';
import type { HydroNode } from '../../core/types/hydro_node.js';
import type { World } from '../../core/types/world.js';
import { control_error } from '../../control/errors.js';
import { can_access_node } from '../../core/recall/mode_gates.js';
import { decide_memory_asset_access, memory_asset_from_node, type memory_asset_access } from '../../core/project/project_assets.js';
import { permission_error } from './errors.js';
import type { mcp_tool_name } from './tool_allowlist.js';

export type mcp_access = {
    user_id: string;
    project_id: string | null;
    team_ids: readonly string[];
    roles: readonly string[];
    agent_id: string | null;
    framework: string | null;
    read_only: boolean;
    allowed_tools: ReadonlySet<mcp_tool_name>;
    source_ids?: readonly string[];
    task_id?: string | null;
    // Owners of a personal space may read private source-permission memories in that space.
    allow_private?: boolean;
};

export type permission_request = {
    user_id?: string;
    project_id?: string | null;
    project_ids?: readonly string[];
    team_ids?: readonly string[];
    source_ids?: readonly string[];
    allow_private?: boolean;
    node_allowed?: (node: HydroNode) => boolean;
};

// Caller identity is never trusted as a grant: a supplied value must match the authenticated or
// configured identity, and an absent server identity rejects any supplied value.
export function resolve_agent(access: mcp_access, requested?: string): string | undefined {
    if (requested !== undefined && requested !== access.agent_id) {
        throw new permission_error('permission_denied', `permission denied for agent: ${requested}`);
    }
    return access.agent_id ?? undefined;
}

export function resolve_framework(access: mcp_access, requested?: string): string | undefined {
    if (requested !== undefined && (!access.framework || requested.toLocaleLowerCase() !== access.framework.toLocaleLowerCase())) {
        throw new permission_error('permission_denied', `permission denied for framework: ${requested}`);
    }
    return access.framework ?? undefined;
}

export function resolve_task_id(access: mcp_access, requested?: string): string | undefined {
    if (requested !== undefined && requested !== access.task_id) {
        throw new permission_error('permission_denied', `permission denied for task: ${requested}`);
    }
    return access.task_id ?? undefined;
}

export function assert_tool_allowed(access: mcp_access, tool: mcp_tool_name): void {
    if (!access.allowed_tools.has(tool)) throw new permission_error('tool_not_allowed', `MCP tool is not allowed: ${tool}`);
}

export function assert_write_allowed(access: mcp_access, tool: mcp_tool_name): void {
    assert_tool_allowed(access, tool);
    if (access.read_only) throw new permission_error('read_only', `MCP server is read-only; ${tool} is blocked`);
}

export function resolve_user(access: mcp_access, requested?: string): string {
    if (requested && requested !== access.user_id) {
        throw new control_error('identity_mismatch', 'user_id does not match the authenticated identity');
    }
    return access.user_id;
}

export function resolve_project(access: mcp_access, requested?: string | null): string | null {
    const project_id = requested ?? access.project_id;
    if (access.project_id && project_id !== access.project_id) {
        throw new permission_error('permission_denied', `permission denied for project: ${project_id ?? 'none'}`);
    }
    return project_id;
}

export const asset_access_for = (access: mcp_access): memory_asset_access => ({
    user_id: access.user_id,
    team_ids: [...access.team_ids],
    roles: [...access.roles],
    ...(access.agent_id ? { agent_id: access.agent_id } : {}),
    ...(access.framework ? { framework: access.framework } : {}),
    ...(access.task_id ? { task_id: access.task_id } : {}),
});

// Asset events live in the project's assets world, which project recall walks, so their own ACL
// has to run alongside the node's source permission.
export function assert_asset_readable(access: mcp_access, node: HydroNode): void {
    if (node.metadata.project_event_kind !== 'asset') return;
    const decision = decide_memory_asset_access(memory_asset_from_node(node), asset_access_for(access), 'read');
    if (!decision.allowed) throw new permission_error('permission_denied', `permission denied for asset memory: ${node.id}`);
}

export function asset_node_filter(access: mcp_access): (node: HydroNode) => boolean {
    return (node) => {
        try { assert_asset_readable(access, node); return true; } catch { return false; }
    };
}

// The single builder every MCP tool and HTTP route uses to turn an access record into a complete
// gate context. Extra caller filters can only narrow the authenticated access and never replace
// the server-side asset filter.
export function permission_context_for(access: mcp_access, request: permission_request = {}): NonNullable<GateContext['permission_context']> {
    const user_id = resolve_user(access, request.user_id);
    const project_id = resolve_project(access, request.project_id);
    const allowed_projects = project_id ? [project_id] : [];
    const project_ids = request.project_ids === undefined
        ? allowed_projects
        : request.project_ids.filter((id) => allowed_projects.includes(id));
    // Caller filters only narrow the identity: teams must be memberships, sources must be
    // server-approved for this access, and private access follows personal-space ownership.
    const allowed_teams = new Set(access.team_ids);
    const team_ids = request.team_ids === undefined
        ? [...allowed_teams]
        : request.team_ids.filter((id) => allowed_teams.has(id));
    const allowed_sources = new Set(access.source_ids ?? []);
    const source_ids = request.source_ids === undefined
        ? [...allowed_sources]
        : request.source_ids.filter((id) => allowed_sources.has(id));
    const allow_private = access.allow_private === true && request.allow_private !== false;
    const asset_filter = asset_node_filter(access);
    const extra = typeof request.node_allowed === 'function' ? request.node_allowed : undefined;
    return {
        user_id,
        team_ids,
        project_ids: [...project_ids],
        source_ids,
        allow_private,
        node_allowed: extra ? (node) => asset_filter(node) && extra(node) : asset_filter,
    };
}

export function recall_permission(access: mcp_access, user_id?: string, project_id?: string): NonNullable<GateContext['permission_context']> {
    return permission_context_for(access, { user_id, project_id });
}

export function assert_node_readable(access: mcp_access, node: HydroNode): void {
    const node_project = typeof node.metadata.project_id === 'string' ? node.metadata.project_id : null;
    if (access.project_id && node_project !== access.project_id) {
        throw new permission_error('permission_denied', `permission denied for memory: ${node.id}`);
    }
    // With no pinned project an MCP node is still scoped to its own project metadata, matching
    // the default project read path without widening access to any other project.
    const project_id = access.project_id ?? node_project;
    const context = permission_context_for(access, { project_id });
    const verdict = can_access_node(node, { now: Date.now(), permission_context: context });
    if (!verdict.allowed) {
        throw new permission_error('permission_denied', `permission denied for memory: ${node.id}: ${verdict.reason ?? 'denied'}`);
    }
}

export function assert_world_readable(access: mcp_access, world: World): void {
    const project_id = typeof world.metadata.project_id === 'string' ? world.metadata.project_id : null;
    if (access.project_id && project_id !== null && project_id !== access.project_id) {
        throw new permission_error('permission_denied', `permission denied for world: ${world.id}`);
    }
    const permission = world.contracts?.source_permission;
    if (access.project_id && permission && (!Array.isArray(permission.project_ids) || (permission.project_ids.length > 0 && !permission.project_ids.includes(access.project_id)))) {
        throw new permission_error('permission_denied', `permission denied for world: ${world.id}`);
    }
}
