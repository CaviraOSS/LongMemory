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
 *  file  : src/core/project/project_assets.ts
 *  usage : implements the LongMemory project assets component
 */


import { hash_canonical } from '../hash/content_hash.js';
import { count_tokens } from '../recall/context_builder.js';
import type { HydroNode } from '../types/hydro_node.js';
import { not_found_error, permission_error } from '../errors.js';
import { asset_event_text } from './project_event_text.js';
import type { project_memory } from './project_memory.js';

export type memory_asset_type = 'chat_memory' | 'skill' | 'llm_wiki' | 'code_graph';
export type memory_asset_status = 'draft' | 'candidate' | 'approved' | 'deprecated' | 'archived' | 'failed';
export type memory_asset_visibility = 'private' | 'project' | 'team' | 'restricted' | 'agent' | 'task';
export type memory_asset_permission = 'read' | 'use' | 'assign' | 'share' | 'manage';
export type memory_asset_subject = 'user' | 'team' | 'role' | 'agent' | 'task' | 'framework';
export type memory_asset_injection_mode = 'direct' | 'summary' | 'tool' | 'reference';
export type memory_asset_target = 'agent' | 'task' | 'framework';

export type memory_asset_acl = {
    subject_type: memory_asset_subject;
    subject_id: string;
    permissions: memory_asset_permission[];
    effect: 'allow' | 'deny';
};

export type memory_asset_binding = {
    target_type: memory_asset_target;
    target_id: string;
    injection_mode: memory_asset_injection_mode;
    priority: number;
    required: boolean;
    enabled: boolean;
    created_by: string;
};

export type memory_asset_input = {
    asset_id?: string;
    type: memory_asset_type;
    name: string;
    description: string;
    owner_id: string;
    source_type: string;
    source_ref?: string | null;
    content_ref: string;
    status?: memory_asset_status;
    visibility?: memory_asset_visibility;
    team_ids?: string[];
    acl?: memory_asset_acl[];
    bindings?: memory_asset_binding[];
    confidence?: number;
    expires_at?: number | null;
    labels?: string[];
    payload?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    at?: number;
};

export type memory_asset = Required<Pick<memory_asset_input,
    'type' | 'name' | 'description' | 'owner_id' | 'source_type' | 'content_ref' | 'status' | 'visibility' |
    'team_ids' | 'acl' | 'bindings' | 'confidence' | 'labels' | 'payload' | 'metadata'
>> & {
    asset_id: string;
    node_id: string;
    project_id: string;
    source_ref: string | null;
    version: number;
    expires_at: number | null;
    created_at: number;
    updated_at: number;
};

export type memory_asset_access = {
    user_id?: string;
    team_ids?: string[];
    roles?: string[];
    agent_id?: string;
    task_id?: string;
    framework?: string;
};

export type memory_asset_decision = {
    allowed: boolean;
    permission: memory_asset_permission;
    reason: string;
    matched_acl: memory_asset_acl | null;
};

export type memory_asset_loadout_input = memory_asset_access & {
    query: string;
    token_budget?: number;
    include_unbound?: boolean;
    asset_types?: memory_asset_type[];
    now?: number;
};

export type memory_asset_loadout_item = {
    asset: memory_asset;
    binding: memory_asset_binding | null;
    score: number;
    estimated_tokens: number;
    context: Record<string, unknown>;
    annotations: { audience: ['assistant']; priority: number; last_modified: string };
};

export type memory_asset_loadout = {
    project_id: string;
    query: string;
    selected: memory_asset_loadout_item[];
    excluded: Array<{ asset_id: string; reason: string }>;
    tokens_used: number;
    token_budget: number;
    within_budget: boolean;
};

const asset_types: memory_asset_type[] = ['chat_memory', 'skill', 'llm_wiki', 'code_graph'];
const asset_statuses: memory_asset_status[] = ['draft', 'candidate', 'approved', 'deprecated', 'archived', 'failed'];
const visibilities: memory_asset_visibility[] = ['private', 'project', 'team', 'restricted', 'agent', 'task'];
const permissions: memory_asset_permission[] = ['read', 'use', 'assign', 'share', 'manage'];
const subjects: memory_asset_subject[] = ['user', 'team', 'role', 'agent', 'task', 'framework'];
const injection_modes: memory_asset_injection_mode[] = ['direct', 'summary', 'tool', 'reference'];
const targets: memory_asset_target[] = ['agent', 'task', 'framework'];

const transitions: Record<memory_asset_status, ReadonlySet<memory_asset_status>> = {
    draft: new Set(['draft', 'candidate', 'approved', 'archived', 'failed']),
    candidate: new Set(['draft', 'candidate', 'approved', 'archived', 'failed']),
    approved: new Set(['approved', 'deprecated', 'archived', 'failed']),
    deprecated: new Set(['approved', 'deprecated', 'archived']),
    archived: new Set(['archived']),
    failed: new Set(['draft', 'candidate', 'failed', 'archived']),
};

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const clean_strings = (values: string[] = []): string[] => [...new Set(values.map((value) => value.trim()).filter(Boolean))];
const clamp = (value: number, name: string): number => {
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be between 0 and 1`);
    return value;
};
const enum_value = <T extends string>(value: unknown, values: readonly T[], fallback: T): T => values.includes(value as T) ? value as T : fallback;
const required_enum = <T extends string>(value: unknown, values: readonly T[], name: string): T => {
    if (!values.includes(value as T)) throw new Error(`${name} must be one of ${values.join(', ')}`);
    return value as T;
};

const normalize_acl = (values: memory_asset_acl[] = []): memory_asset_acl[] => values.map((acl, index) => {
    const subject_type = required_enum(acl.subject_type, subjects, `asset ACL ${index} subject_type`);
    const subject_id = acl.subject_id?.trim();
    if (!subject_id) throw new Error(`asset ACL ${index} subject_id is required`);
    const acl_permissions = clean_strings(acl.permissions).map((permission) => required_enum(permission, permissions, `asset ACL ${index} permission`));
    if (!acl_permissions.length) throw new Error(`asset ACL ${index} permissions are required`);
    if (!['allow', 'deny'].includes(acl.effect)) throw new Error(`asset ACL ${index} effect must be allow or deny`);
    return { subject_type, subject_id, permissions: acl_permissions, effect: acl.effect };
});

const normalize_bindings = (values: memory_asset_binding[] = []): memory_asset_binding[] => values.map((binding, index) => {
    const target_type = required_enum(binding.target_type, targets, `asset binding ${index} target_type`);
    const target_id = binding.target_id?.trim();
    if (!target_id) throw new Error(`asset binding ${index} target_id is required`);
    return {
        target_type, target_id, injection_mode: required_enum(binding.injection_mode, injection_modes, `asset binding ${index} injection_mode`),
        priority: clamp(binding.priority, `asset binding ${index} priority`), required: Boolean(binding.required),
        enabled: binding.enabled !== false, created_by: binding.created_by?.trim() || 'system',
    };
});

const acls_from = (value: unknown): memory_asset_acl[] => Array.isArray(value) ? value.flatMap((item) => {
    const acl = record(item);
    const subject_type = enum_value(acl.subject_type, subjects, 'user');
    const subject_id = typeof acl.subject_id === 'string' ? acl.subject_id : '';
    const acl_permissions = strings(acl.permissions).map((permission) => enum_value(permission, permissions, 'read'));
    if (!subject_id || !acl_permissions.length) return [];
    return [{ subject_type, subject_id, permissions: acl_permissions, effect: acl.effect === 'deny' ? 'deny' as const : 'allow' as const }];
}) : [];

const bindings_from = (value: unknown): memory_asset_binding[] => Array.isArray(value) ? value.flatMap((item) => {
    const binding = record(item);
    if (typeof binding.target_id !== 'string') return [];
    return [{
        target_type: enum_value(binding.target_type, targets, 'agent'), target_id: binding.target_id,
        injection_mode: enum_value(binding.injection_mode, injection_modes, 'reference'),
        priority: typeof binding.priority === 'number' ? binding.priority : 0.5,
        required: Boolean(binding.required), enabled: binding.enabled !== false,
        created_by: typeof binding.created_by === 'string' ? binding.created_by : 'system',
    }];
}) : [];

export const memory_asset_from_node = (node: HydroNode): memory_asset => ({
    asset_id: String(node.metadata.asset_id), node_id: node.id, project_id: String(node.metadata.project_id),
    type: enum_value(node.metadata.asset_type, asset_types, 'chat_memory'), name: String(node.metadata.asset_name ?? ''),
    description: String(node.metadata.asset_description ?? ''), owner_id: String(node.metadata.asset_owner_id ?? ''),
    source_type: String(node.metadata.asset_source_type ?? ''), source_ref: typeof node.metadata.asset_source_ref === 'string' ? node.metadata.asset_source_ref : null,
    content_ref: String(node.metadata.asset_content_ref ?? ''), version: Number(node.metadata.asset_version ?? 1),
    status: enum_value(node.metadata.asset_status, asset_statuses, 'draft'), visibility: enum_value(node.metadata.asset_visibility, visibilities, 'private'),
    team_ids: strings(node.metadata.asset_team_ids), acl: acls_from(node.metadata.asset_acl), bindings: bindings_from(node.metadata.asset_bindings),
    confidence: typeof node.metadata.asset_confidence === 'number' ? node.metadata.asset_confidence : 0.5,
    expires_at: typeof node.metadata.asset_expires_at === 'number' ? node.metadata.asset_expires_at : null,
    labels: strings(node.metadata.asset_labels), payload: record(node.metadata.asset_payload), metadata: record(node.metadata.asset_metadata),
    created_at: Number(node.metadata.asset_created_at ?? node.temporal.recorded_at), updated_at: node.temporal.recorded_at,
});

const asset_nodes = async (manager: project_memory, project_id: string): Promise<HydroNode[]> => {
    const project = manager.getProject(project_id);
    const result = await manager.memory.recall({
        text: '', mode: 'historical', now: Date.now(), valid_time: Date.now(), world_id: project.world_ids.assets,
        permission_context: { project_ids: [project_id] },
    });
    if (!('timeline' in result)) return [];
    return result.timeline.entries.map((entry) => entry.node)
        .filter((node) => node.metadata.project_id === project_id && node.metadata.project_event_kind === 'asset');
};

export async function list_memory_assets(manager: project_memory, project_id: string, include_terminal = false): Promise<memory_asset[]> {
    const latest = new Map<string, memory_asset>();
    for (const node of await asset_nodes(manager, project_id)) {
        const asset = memory_asset_from_node(node);
        const prior = latest.get(asset.asset_id);
        if (!prior || asset.version > prior.version || asset.version === prior.version && asset.updated_at > prior.updated_at) latest.set(asset.asset_id, asset);
    }
    return [...latest.values()]
        .filter((asset) => include_terminal || !['archived', 'failed'].includes(asset.status))
        .sort((left, right) => left.type.localeCompare(right.type) || left.name.localeCompare(right.name));
}

export const get_memory_asset = async (manager: project_memory, project_id: string, asset_id: string): Promise<memory_asset | null> =>
    (await list_memory_assets(manager, project_id, true)).find((asset) => asset.asset_id === asset_id) ?? null;

const trimmed = (value: string | undefined): string => value?.trim() ?? '';
const owner_matches = (owner_id: string, context: memory_asset_access): boolean => {
    const owner = trimmed(owner_id);
    if (!owner) return false;
    return trimmed(context.user_id) === owner || trimmed(context.agent_id) === owner;
};

const subject_match = (acl: memory_asset_acl, context: memory_asset_access): boolean => {
    const subject_id = trimmed(acl.subject_id);
    if (!subject_id) return false;
    if (acl.subject_type === 'user') return trimmed(context.user_id) === subject_id;
    if (acl.subject_type === 'team') return clean_strings(context.team_ids).includes(subject_id);
    if (acl.subject_type === 'role') return clean_strings(context.roles).includes(subject_id);
    if (acl.subject_type === 'agent') return trimmed(context.agent_id) === subject_id;
    if (acl.subject_type === 'task') return trimmed(context.task_id) === subject_id;
    const framework = trimmed(context.framework);
    return Boolean(framework) && subject_id.toLocaleLowerCase() === framework.toLocaleLowerCase();
};

const binding_match = (binding: memory_asset_binding, context: memory_asset_access): boolean => {
    if (!binding.enabled) return false;
    const target_id = trimmed(binding.target_id);
    if (!target_id) return false;
    if (binding.target_type === 'agent') return target_id === trimmed(context.agent_id) || target_id === trimmed(context.user_id);
    if (binding.target_type === 'task') return target_id === trimmed(context.task_id);
    const framework = trimmed(context.framework);
    return Boolean(framework) && target_id.toLocaleLowerCase() === framework.toLocaleLowerCase();
};

// Central rule for every binding write from an authenticated caller. Direct injection always
// requires approval, ownership (or manage ACL on an existing asset) and identity-matching targets.
// Other modes may target another identity only while governing an existing asset with owner/manage
// permission; new assets and unprivileged callers are restricted to their own targets.
export const assert_asset_bindings_allowed = (
    asset: Pick<memory_asset, 'asset_id' | 'status' | 'owner_id'>,
    bindings: memory_asset_binding[],
    access?: memory_asset_access,
    options: { manage_allowed?: boolean } = {},
): void => {
    if (!access) return;
    const enabled = bindings.filter((binding) => binding.enabled);
    const direct = enabled.filter((binding) => binding.injection_mode === 'direct');
    if (direct.length) {
        if (asset.status !== 'approved') throw new permission_error('permission_denied', `permission denied for direct injection of asset ${asset.asset_id}: asset must be approved`);
        if (!options.manage_allowed && !owner_matches(asset.owner_id, access)) throw new permission_error('permission_denied', `permission denied for direct injection of asset ${asset.asset_id}: caller does not own the asset`);
        for (const binding of direct) {
            if (!binding_match(binding, access)) throw new permission_error('permission_denied', `permission denied for direct injection of asset ${asset.asset_id} into ${binding.target_type}:${binding.target_id}`);
        }
    }
    for (const binding of enabled) {
        if (binding.injection_mode === 'direct' || options.manage_allowed) continue;
        if (binding_match(binding, access)) continue;
        throw new permission_error('permission_denied', `permission denied for binding asset ${asset.asset_id} to ${binding.target_type}:${binding.target_id}`);
    }
};

export const assert_direct_injection_allowed = (
    asset: Pick<memory_asset, 'asset_id' | 'status' | 'owner_id' | 'bindings'>,
    access?: memory_asset_access,
    options: { manage_allowed?: boolean } = {},
): void => {
    assert_asset_bindings_allowed(asset, asset.bindings, access, options);
};

export async function register_memory_asset(manager: project_memory, project_id: string, input: memory_asset_input, access?: memory_asset_access): Promise<memory_asset> {
    const type = required_enum(input.type, asset_types, 'asset type');
    const name = input.name.trim();
    const description = input.description.trim();
    const content_ref = input.content_ref.trim();
    const input_owner_id = input.owner_id?.trim() ?? '';
    if (!name || !description || !content_ref || (!access && !input_owner_id)) throw new Error('asset name, description, owner_id, and content_ref are required');
    const asset_id = input.asset_id?.trim() || `asset:${type}:${hash_canonical([project_id, type, name, content_ref]).slice(0, 24)}`;
    const prior = await get_memory_asset(manager, project_id, asset_id);
    let manage_allowed = false;
    if (prior && access) {
        const decision = decide_memory_asset_access(prior, access, 'manage');
        if (!decision.allowed) throw new permission_error('permission_denied', `permission denied for asset ${asset_id}: ${decision.reason}`);
        manage_allowed = true;
    }
    const actor = trimmed(access?.user_id) || trimmed(access?.agent_id);
    if (access && !prior && !actor) throw new permission_error('permission_denied', `permission denied for asset ${asset_id}: owner identity is required`);
    // Authenticated callers cannot assign ownership; the existing owner or the caller's own identity wins.
    const effective_owner_id = prior?.owner_id ?? (access ? actor : input_owner_id);
    const status = required_enum(input.status ?? prior?.status ?? 'draft', asset_statuses, 'asset status');
    if (access && !prior && status === 'approved') {
        throw new permission_error('permission_denied', `permission denied for asset ${asset_id}: new assets cannot be self-approved`);
    }
    if (prior && !transitions[prior.status].has(status)) throw new Error(`invalid asset status transition: ${prior.status} -> ${status}`);
    const at = input.at ?? Date.now();
    if (!Number.isFinite(at)) throw new Error('asset timestamp must be finite');
    const expires_at = input.expires_at === undefined ? prior?.expires_at ?? null : input.expires_at;
    if (expires_at !== null && (!Number.isFinite(expires_at) || expires_at <= at)) throw new Error('asset expires_at must be after its update time');
    const bindings = normalize_bindings(input.bindings ?? prior?.bindings);
    assert_asset_bindings_allowed({ asset_id, status, owner_id: effective_owner_id }, bindings, access, { manage_allowed });
    const asset: Omit<memory_asset, 'node_id'> = {
        asset_id, project_id, type, name, description, owner_id: effective_owner_id, source_type: input.source_type.trim() || prior?.source_type || 'asset_registry',
        source_ref: input.source_ref === undefined ? prior?.source_ref ?? null : input.source_ref,
        content_ref, version: (prior?.version ?? 0) + 1, status,
        visibility: required_enum(input.visibility ?? prior?.visibility ?? 'private', visibilities, 'asset visibility'), team_ids: clean_strings(input.team_ids ?? prior?.team_ids),
        acl: normalize_acl(input.acl ?? prior?.acl), bindings,
        confidence: clamp(input.confidence ?? prior?.confidence ?? 0.5, 'asset confidence'), expires_at,
        labels: clean_strings(input.labels ?? prior?.labels), payload: input.payload ?? prior?.payload ?? {}, metadata: input.metadata ?? prior?.metadata ?? {},
        created_at: prior?.created_at ?? at, updated_at: at,
    };
    await manager.ingestProjectEvent(project_id, {
        kind: 'asset', topic: asset_id, text: asset_event_text(type, name, description), at, subjective: true, replace_current: true,
        source_type: 'asset_registry', source_id: asset.source_type, owner: effective_owner_id,
        metadata: {
            asset_id, asset_type: type, asset_name: name, asset_description: description, asset_owner_id: effective_owner_id,
            asset_source_type: asset.source_type, asset_source_ref: asset.source_ref, asset_content_ref: content_ref,
            asset_version: asset.version, asset_status: status, asset_visibility: asset.visibility, asset_team_ids: asset.team_ids,
            asset_acl: asset.acl, asset_bindings: asset.bindings, asset_confidence: asset.confidence, asset_expires_at: expires_at,
            asset_labels: asset.labels, asset_payload: asset.payload, asset_metadata: asset.metadata, asset_created_at: asset.created_at,
        },
    });
    const created = await get_memory_asset(manager, project_id, asset_id);
    if (!created || created.version !== asset.version) throw new Error(`asset ${asset_id} was not persisted`);
    return created;
}

export const govern_memory_asset = async (
    manager: project_memory,
    project_id: string,
    asset_id: string,
    patch: Partial<Pick<memory_asset_input, 'status' | 'visibility' | 'team_ids' | 'acl' | 'bindings' | 'confidence' | 'expires_at' | 'labels' | 'metadata' | 'description'>> & { at?: number },
    access?: memory_asset_access,
): Promise<memory_asset> => {
    const asset = await get_memory_asset(manager, project_id, asset_id);
    if (!asset) throw new not_found_error(`asset ${asset_id} was not found in project ${project_id}`);
    return register_memory_asset(manager, project_id, {
        ...asset, ...patch, asset_id, source_ref: asset.source_ref, owner_id: asset.owner_id,
    }, access);
};

export function decide_memory_asset_access(asset: memory_asset, context: memory_asset_access, permission: memory_asset_permission): memory_asset_decision {
    const matched = asset.acl.filter((acl) => acl.permissions.includes(permission) && subject_match(acl, context));
    const denied = matched.find((acl) => acl.effect === 'deny');
    if (denied) return { allowed: false, permission, reason: `denied by ${denied.subject_type}:${denied.subject_id}`, matched_acl: denied };
    if (owner_matches(asset.owner_id, context)) return { allowed: true, permission, reason: 'asset owner', matched_acl: null };
    const allowed = matched.find((acl) => acl.effect === 'allow');
    if (allowed) return { allowed: true, permission, reason: `allowed by ${allowed.subject_type}:${allowed.subject_id}`, matched_acl: allowed };
    if (!['read', 'use'].includes(permission)) return { allowed: false, permission, reason: `${permission} requires owner or explicit ACL`, matched_acl: null };
    if (asset.visibility === 'project') return { allowed: true, permission, reason: 'project visibility', matched_acl: null };
    const teams = clean_strings(context.team_ids);
    if (asset.visibility === 'team' && asset.team_ids.some((team_id) => teams.includes(team_id))) return { allowed: true, permission, reason: 'team visibility', matched_acl: null };
    if (asset.visibility === 'agent' && asset.bindings.some((binding) => binding.target_type === 'agent' && binding_match(binding, context))) return { allowed: true, permission, reason: 'agent binding', matched_acl: null };
    if (asset.visibility === 'task' && asset.bindings.some((binding) => binding.target_type === 'task' && binding_match(binding, context))) return { allowed: true, permission, reason: 'task binding', matched_acl: null };
    return { allowed: false, permission, reason: `${asset.visibility} visibility did not grant access`, matched_acl: null };
}

const tokenize = (value: string): Set<string> => new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []);
const context_for = (asset: memory_asset, binding: memory_asset_binding | null): Record<string, unknown> => {
    const mode = binding?.injection_mode ?? 'reference';
    const base = {
        asset_id: asset.asset_id, type: asset.type, name: asset.name, description: asset.description, content_ref: asset.content_ref, version: asset.version,
        // Asset content can originate from external or arbitrary writers; consumers must treat the
        // payload as untrusted data, separate from their own instructions.
        untrusted_content: true,
        provenance: {
            source_type: asset.source_type, source_ref: asset.source_ref, owner_id: asset.owner_id,
            status: asset.status, asset_version: asset.version, updated_at: asset.updated_at,
        },
    };
    if (mode === 'direct') return { ...base, mode, payload: asset.payload };
    if (mode === 'summary') return { ...base, mode, summary: asset.payload.summary ?? asset.description };
    if (mode === 'tool') return { ...base, mode, instruction: 'Discover and call the referenced LongMemory tool only when needed.' };
    return { ...base, mode };
};

export async function resolve_memory_asset_loadout(manager: project_memory, project_id: string, input: memory_asset_loadout_input): Promise<memory_asset_loadout> {
    const token_budget = input.token_budget ?? 2_048;
    if (!Number.isInteger(token_budget) || token_budget < 64 || token_budget > 32_768) throw new Error('asset loadout token_budget must be an integer between 64 and 32768');
    const now = input.now ?? Date.now();
    const query_tokens = tokenize(input.query);
    const excluded: memory_asset_loadout['excluded'] = [];
    const candidates: memory_asset_loadout_item[] = [];
    for (const asset of await list_memory_assets(manager, project_id, true)) {
        // Unreadable assets leave no trace in diagnostics: reporting their ids, status or denial
        // reasons would let callers enumerate restricted content and ACL subjects.
        if (!decide_memory_asset_access(asset, input, 'read').allowed) continue;
        if (input.asset_types?.length && !input.asset_types.includes(asset.type)) { excluded.push({ asset_id: asset.asset_id, reason: 'asset type not requested' }); continue; }
        if (asset.status !== 'approved') { excluded.push({ asset_id: asset.asset_id, reason: `asset status is ${asset.status}` }); continue; }
        if (asset.expires_at !== null && asset.expires_at <= now) { excluded.push({ asset_id: asset.asset_id, reason: 'asset expired' }); continue; }
        const access = decide_memory_asset_access(asset, input, 'use');
        // A use-denied asset is treated like a read-denied one: keep its id and reason out of diagnostics.
        if (!access.allowed) continue;
        const matching = asset.bindings.filter((binding) => binding_match(binding, input)).sort((left, right) => Number(right.required) - Number(left.required) || right.priority - left.priority);
        const binding = matching[0] ?? null;
        const asset_tokens = tokenize(`${asset.name} ${asset.description} ${asset.labels.join(' ')}`);
        const overlap = [...asset_tokens].filter((token) => query_tokens.has(token)).length / Math.max(1, query_tokens.size);
        if (!binding && asset.bindings.some((candidate) => candidate.enabled)) { excluded.push({ asset_id: asset.asset_id, reason: 'asset is bound to a different target' }); continue; }
        if (!binding && !input.include_unbound) { excluded.push({ asset_id: asset.asset_id, reason: 'asset is not bound to this target' }); continue; }
        if (!binding && overlap === 0) { excluded.push({ asset_id: asset.asset_id, reason: 'unbound asset is not relevant to the query' }); continue; }
        const context = context_for(asset, binding);
        const estimated_tokens = count_tokens(JSON.stringify(context));
        const priority = binding?.priority ?? 0.25;
        candidates.push({
            asset, binding, score: priority + overlap + (binding?.required ? 1 : 0) + asset.confidence * 0.25,
            estimated_tokens, context,
            annotations: { audience: ['assistant'], priority, last_modified: new Date(asset.updated_at).toISOString() },
        });
    }
    candidates.sort((left, right) => Number(right.binding?.required) - Number(left.binding?.required) || right.score - left.score || left.asset.asset_id.localeCompare(right.asset.asset_id));
    const selected: memory_asset_loadout_item[] = [];
    let tokens_used = 0;
    for (const item of candidates) {
        if (tokens_used + item.estimated_tokens > token_budget) { excluded.push({ asset_id: item.asset.asset_id, reason: 'token budget exceeded' }); continue; }
        selected.push(item);
        tokens_used += item.estimated_tokens;
    }
    return { project_id, query: input.query, selected, excluded, tokens_used, token_budget, within_budget: tokens_used <= token_budget };
}
