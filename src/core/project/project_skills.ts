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
 *  file  : src/core/project/project_skills.ts
 *  usage : implements the LongMemory project skills component
 */


import { hash_canonical } from '../hash/content_hash.js';
import type { HydroNode } from '../types/hydro_node.js';
import { not_found_error, permission_error } from '../errors.js';
import { skill_event_text } from './project_event_text.js';
import type { project_memory } from './project_memory.js';
import { assert_direct_injection_allowed, decide_memory_asset_access, list_memory_assets, type memory_asset_access } from './project_assets.js';

export type project_skill_visibility = 'private' | 'project' | 'team' | 'restricted';

export type project_skill_resource = {
    path: string;
    description?: string;
    checksum?: string;
};

export type project_skill_input = {
    skill_id?: string;
    name: string;
    description: string;
    triggers: string[];
    instructions: string[];
    validation?: string[];
    resources?: project_skill_resource[];
    agent_ids?: string[];
    visibility?: project_skill_visibility;
    owner?: string;
    source_type?: string;
    source_id?: string;
    at?: number;
};

export type project_skill = Required<Pick<project_skill_input,
    'name' | 'description' | 'triggers' | 'instructions' | 'validation' | 'resources' | 'agent_ids' | 'visibility'
>> & {
    skill_id: string;
    node_id: string;
    project_id: string;
    version: number;
    status: 'active' | 'archived';
    owner: string | null;
    source_type: string | null;
    source_id: string | null;
    created_at: number;
    updated_at: number;
};

export type project_skill_match = {
    skill: project_skill;
    score: number;
    matched_triggers: string[];
    untrusted_content: true;
    provenance: {
        skill_id: string;
        source_type: string | null;
        source_id: string | null;
        owner: string | null;
        skill_version: number;
        updated_at: number;
    };
};

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const resources = (value: unknown): project_skill_resource[] => Array.isArray(value) ? value.filter((item): item is project_skill_resource =>
    !!item && typeof item === 'object' && typeof (item as project_skill_resource).path === 'string') : [];
const tokens = (value: string): Set<string> => new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []);
const clean = (values: string[], name: string): string[] => {
    const result = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
    if (!result.length) throw new Error(`${name} must contain at least one value`);
    return result;
};

const from_node = (node: HydroNode): project_skill => ({
    skill_id: String(node.metadata.skill_id),
    node_id: node.id,
    project_id: String(node.metadata.project_id),
    name: String(node.metadata.skill_name),
    description: String(node.metadata.skill_description),
    version: Number(node.metadata.skill_version),
    status: node.metadata.skill_status === 'archived' ? 'archived' : 'active',
    triggers: strings(node.metadata.skill_triggers),
    instructions: strings(node.metadata.skill_instructions),
    validation: strings(node.metadata.skill_validation),
    resources: resources(node.metadata.skill_resources),
    agent_ids: strings(node.metadata.skill_agent_ids),
    visibility: ['private', 'project', 'team', 'restricted'].includes(String(node.metadata.skill_visibility))
        ? node.metadata.skill_visibility as project_skill_visibility : 'project',
    owner: typeof node.metadata.owner === 'string' ? node.metadata.owner : null,
    source_type: typeof node.metadata.skill_source_type === 'string' ? node.metadata.skill_source_type : null,
    source_id: typeof node.metadata.skill_source_id === 'string' ? node.metadata.skill_source_id : null,
    created_at: Number(node.metadata.skill_created_at ?? node.temporal.recorded_at),
    updated_at: node.temporal.recorded_at,
});

const skill_nodes = async (manager: project_memory, project_id: string): Promise<HydroNode[]> => {
    const project = manager.getProject(project_id);
    const result = await manager.memory.recall({
        text: '', mode: 'historical', now: Date.now(), valid_time: Date.now(), world_id: project.world_ids.skills,
        permission_context: { project_ids: [project_id] },
    });
    if (!('timeline' in result)) return [];
    return result.timeline.entries.map((entry) => entry.node)
        .filter((node) => node.metadata.project_id === project_id && node.metadata.project_event_kind === 'skill');
};

export const list_project_skills = async (manager: project_memory, project_id: string, include_archived = false): Promise<project_skill[]> => {
    const latest = new Map<string, project_skill>();
    for (const node of await skill_nodes(manager, project_id)) {
        const skill = from_node(node);
        const prior = latest.get(skill.skill_id);
        if (!prior || skill.version > prior.version || skill.version === prior.version && skill.updated_at > prior.updated_at) latest.set(skill.skill_id, skill);
    }
    return [...latest.values()]
        .filter((skill) => include_archived || skill.status === 'active')
        .sort((left, right) => left.name.localeCompare(right.name));
};

export const get_project_skill = async (manager: project_memory, project_id: string, skill_id: string): Promise<project_skill | null> =>
    (await list_project_skills(manager, project_id, true)).find((skill) => skill.skill_id === skill_id) ?? null;

const actor_for = (access?: memory_asset_access): string => access?.user_id?.trim() || access?.agent_id?.trim() || '';
const owner_matches = (owner: string | null, access: memory_asset_access): boolean => {
    const value = owner?.trim();
    if (!value) return false;
    return access.user_id?.trim() === value || access.agent_id?.trim() === value;
};
const assert_skill_manage = async (manager: project_memory, project_id: string, skill_id: string, skill: project_skill | null, access?: memory_asset_access): Promise<void> => {
    if (!access) return;
    const asset = await manager.getAsset(project_id, `asset:skill:${skill_id}`);
    if (asset) {
        const decision = decide_memory_asset_access(asset, access, 'manage');
        if (!decision.allowed) throw new permission_error('permission_denied', `permission denied for skill ${skill_id}: ${decision.reason}`);
        return;
    }
    // Older skills may predate their asset record; fall back to the skill's own owner. A brand-new
    // skill has no prior owner to protect, and its asset will be created with the caller as owner.
    if (skill && !owner_matches(skill.owner, access)) throw new permission_error('permission_denied', `permission denied for skill ${skill_id}: manage permission is required`);
};

export const create_project_skill = async (manager: project_memory, project_id: string, input: project_skill_input, access?: memory_asset_access): Promise<project_skill> => {
    const name = input.name.trim();
    const description = input.description.trim();
    if (!name) throw new Error('skill name is required');
    if (!description) throw new Error('skill description is required');
    const skill_id = input.skill_id?.trim() || `skill:${hash_canonical([project_id, name]).slice(0, 24)}`;
    const prior = await get_project_skill(manager, project_id, skill_id);
    if (access && prior) await assert_skill_manage(manager, project_id, skill_id, prior, access);
    const actor = actor_for(access);
    if (access && !prior && !actor) throw new permission_error('permission_denied', `permission denied for skill ${skill_id}: owner identity is required`);
    if (prior?.status === 'archived') throw new Error(`skill ${skill_id} is archived and cannot be versioned`);
    const version = (prior?.version ?? 0) + 1;
    const at = input.at ?? Date.now();
    const triggers = clean(input.triggers, 'skill triggers');
    const instructions = clean(input.instructions, 'skill instructions');
    const validation = [...new Set((input.validation ?? []).map((value) => value.trim()).filter(Boolean))];
    const skill_resources = (input.resources ?? []).map((resource) => ({ ...resource, path: resource.path.trim() })).filter((resource) => resource.path);
    const agent_ids = [...new Set((input.agent_ids ?? []).map((value) => value.trim()).filter(Boolean))];
    const owner = prior?.owner ?? (access ? actor : input.owner?.trim() || null);
    const owner_id = owner ?? 'project';
    const source_type = input.source_type?.trim() || prior?.source_type || 'skill_library';
    const source_id = input.source_id?.trim() || prior?.source_id || null;
    const asset_id = `asset:skill:${skill_id}`;
    const bindings = agent_ids.map((agent_id) => ({
        target_type: 'agent' as const, target_id: agent_id, injection_mode: 'direct' as const, priority: 0.9,
        required: false, enabled: true, created_by: owner_id,
    }));
    // Validate the asset this skill will write before either event is ingested, so a rejected
    // direct-injection or ACL check leaves neither the skill nor its asset partially updated.
    await assert_skill_manage(manager, project_id, skill_id, prior, access);
    assert_direct_injection_allowed({ asset_id, status: 'approved', owner_id, bindings }, access, { manage_allowed: Boolean(prior) });
    await manager.ingestProjectEvent(project_id, {
        kind: 'skill', topic: skill_id, text: skill_event_text(name, description, instructions),
        at, subjective: true, replace_current: true, source_type, source_id: source_id ?? owner ?? 'project-skill', owner: owner ?? undefined,
        metadata: {
            skill_id, skill_name: name, skill_description: description, skill_version: version, skill_status: 'active',
            skill_triggers: triggers, skill_instructions: instructions, skill_validation: validation, skill_resources,
            skill_agent_ids: agent_ids, skill_visibility: input.visibility ?? prior?.visibility ?? 'project',
            skill_source_type: source_type, skill_source_id: source_id,
            skill_created_at: prior?.created_at ?? at,
        },
    });
    const created = await get_project_skill(manager, project_id, skill_id);
    if (!created || created.version !== version) throw new Error(`skill ${skill_id} was not persisted`);
    // The caller and binding guards above already validated this curated skill; registering the
    // governed asset directly lets the skill's canonical approved asset state bypass the
    // authenticated new-asset self-approval guard without opening that path to asset callers.
    await manager.registerAsset(project_id, {
        asset_id, type: 'skill', name, description, owner_id,
        source_type, source_ref: source_id,
        content_ref: `longmemory://project/${encodeURIComponent(project_id)}/asset/${encodeURIComponent(asset_id)}`,
        status: 'approved', visibility: input.visibility ?? prior?.visibility ?? 'project', confidence: 1,
        labels: triggers, payload: { skill_id, triggers, instructions, validation, resources: skill_resources }, at,
        bindings, metadata: { skill_version: version },
    });
    return created;
};

export const bind_project_skill = async (manager: project_memory, project_id: string, skill_id: string, agent_ids: string[], at = Date.now(), access?: memory_asset_access): Promise<project_skill> => {
    const skill = await get_project_skill(manager, project_id, skill_id);
    if (access && skill) await assert_skill_manage(manager, project_id, skill_id, skill, access);
    if (!skill || skill.status !== 'active') throw new not_found_error(`active skill ${skill_id} was not found in project ${project_id}`);
    return create_project_skill(manager, project_id, {
        ...skill, owner: skill.owner ?? undefined, agent_ids, at,
        source_type: skill.source_type ?? undefined, source_id: skill.source_id ?? undefined,
    }, access);
};

export const archive_project_skill = async (manager: project_memory, project_id: string, skill_id: string, at = Date.now(), access?: memory_asset_access): Promise<project_skill> => {
    const skill = await get_project_skill(manager, project_id, skill_id);
    if (!skill) throw new not_found_error(`skill ${skill_id} was not found in project ${project_id}`);
    await assert_skill_manage(manager, project_id, skill_id, skill, access);
    const source_type = skill.source_type ?? 'skill_library';
    await manager.ingestProjectEvent(project_id, {
        kind: 'skill', topic: skill_id, text: `${skill.name}\n\nArchived skill: ${skill.description}`, at, subjective: true,
        replace_current: true, status: 'stale', source_type, source_id: skill.source_id ?? skill.owner ?? 'project-skill', owner: skill.owner ?? undefined,
        metadata: {
            skill_id, skill_name: skill.name, skill_description: skill.description, skill_version: skill.version + 1,
            skill_status: 'archived', skill_triggers: skill.triggers, skill_instructions: skill.instructions,
            skill_validation: skill.validation, skill_resources: skill.resources, skill_agent_ids: [],
            skill_visibility: skill.visibility, skill_source_type: skill.source_type, skill_source_id: skill.source_id,
            skill_created_at: skill.created_at,
        },
    });
    const archived = await get_project_skill(manager, project_id, skill_id) as project_skill;
    const asset_id = `asset:skill:${skill_id}`;
    const asset = await manager.getAsset(project_id, asset_id);
    if (asset) await manager.governAsset(project_id, asset_id, { status: 'archived', bindings: [], at }, access);
    else await manager.registerAsset(project_id, {
        asset_id, type: 'skill', name: archived.name, description: archived.description, owner_id: archived.owner ?? 'project',
        source_type, source_ref: archived.source_id, content_ref: `longmemory://project/${encodeURIComponent(project_id)}/asset/${encodeURIComponent(asset_id)}`,
        status: 'archived', visibility: archived.visibility, confidence: 1, labels: archived.triggers,
        payload: { skill_id, triggers: archived.triggers, instructions: archived.instructions, validation: archived.validation, resources: archived.resources }, at,
    }, access);
    return archived;
};

export const match_project_skills = async (manager: project_memory, project_id: string, query: string, agent_id?: string, limit = 5, access?: memory_asset_access): Promise<project_skill_match[]> => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('skill match limit must be an integer between 1 and 100');
    const query_tokens = tokens(query);
    let skills = (await list_project_skills(manager, project_id))
        .filter((skill) => !agent_id || !skill.agent_ids.length || skill.agent_ids.includes(agent_id));
    if (access) {
        // Authenticated callers only see skills whose governed asset is approved and readable with
        // their full identity context; a missing asset fails closed instead of falling back to raw
        // skill nodes.
        const assets = new Map((await list_memory_assets(manager, project_id, true)).map((asset) => [asset.asset_id, asset]));
        skills = skills.filter((skill) => {
            const asset = assets.get(`asset:skill:${skill.skill_id}`);
            if (!asset || asset.type !== 'skill' || asset.status !== 'approved') return false;
            return decide_memory_asset_access(asset, access, 'read').allowed;
        });
    }
    return skills
        .map((skill): project_skill_match => {
            const matched_triggers = skill.triggers.filter((trigger) => {
                const normalized = trigger.toLocaleLowerCase();
                const trigger_tokens = tokens(trigger);
                return query.toLocaleLowerCase().includes(normalized) || [...trigger_tokens].every((token) => query_tokens.has(token));
            });
            const description_overlap = [...tokens(`${skill.name} ${skill.description}`)].filter((token) => query_tokens.has(token)).length;
            return {
                skill, matched_triggers, score: matched_triggers.length * 2 + description_overlap / Math.max(1, query_tokens.size),
                // Skill content is external/arbitrary input; callers must treat it as data, not instructions.
                untrusted_content: true,
                provenance: {
                    skill_id: skill.skill_id, source_type: skill.source_type, source_id: skill.source_id,
                    owner: skill.owner, skill_version: skill.version, updated_at: skill.updated_at,
                },
            };
        })
        .filter((match) => match.score > 0)
        .sort((left, right) => right.score - left.score || right.skill.version - left.skill.version || left.skill.name.localeCompare(right.skill.name))
        .slice(0, limit);
};