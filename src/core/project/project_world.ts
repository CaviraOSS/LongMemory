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
 *  file  : src/core/project/project_world.ts
 *  usage : implements the LongMemory project world component
 */


import type { connector_permission } from '../connectors/permission.js';
import type { planned_world } from '../connectors/source_event.js';
import type { Contract } from '../types/contract.js';

export type ProjectMemoryContract = {
    visible_to_project_agents: boolean;
    visible_to_user: boolean;
    visible_to_team: boolean;
    use_for_code_generation: boolean;
    use_for_planning: boolean;
    use_for_debugging: boolean;
    use_for_decision_making: boolean;
    requires_source_citation: boolean;
    freshness_required: boolean;
};

export type project_source_summary = {
    connector_id: string;
    source_type: string;
    label: string;
    current_ref: string | null;
    linked_at: number;
    last_synced_at: number | null;
};

export type ProjectWorld = {
    id: string;
    tenant_id: string;
    organization_id: string;
    project_id: string;
    name: string;
    description: string;
    root_world_id: string;
    world_ids: Record<project_world_kind, string>;
    linked_sources: project_source_summary[];
    active_goals: string[];
    active_constraints: string[];
    current_architecture_summary: string | null;
    current_decisions: string[];
    unresolved_questions: string[];
    open_tasks: string[];
    coding_conventions: string[];
    deployment_targets: string[];
    risk_register: string[];
    contract: ProjectMemoryContract;
    created_at: number;
    updated_at: number;
};

export type project_world_kind =
    | 'repositories'
    | 'documents'
    | 'issues'
    | 'deployments'
    | 'decisions'
    | 'agent_sessions'
    | 'architecture'
    | 'tasks'
    | 'conventions'
    | 'failures'
    | 'goals'
    | 'constraints'
    | 'questions'
    | 'risks'
    | 'references'
    | 'skills'
    | 'assets';

export const project_world_kinds: project_world_kind[] = [
    'repositories', 'documents', 'issues', 'deployments', 'decisions', 'agent_sessions', 'architecture', 'tasks',
    'conventions', 'failures', 'goals', 'constraints', 'questions', 'risks', 'references', 'skills', 'assets',
];

export type project_config = {
    tenant_id: string;
    organization_id?: string;
    project_id: string;
    name: string;
    description?: string;
    contract?: Partial<ProjectMemoryContract>;
    db_path?: string;
    store?: 'memory' | 'sqlite';
    max_context_tokens?: number;
    created_at?: number;
};

export const default_project_contract = (): ProjectMemoryContract => ({
    visible_to_project_agents: true,
    visible_to_user: true,
    visible_to_team: true,
    use_for_code_generation: true,
    use_for_planning: true,
    use_for_debugging: true,
    use_for_decision_making: true,
    requires_source_citation: true,
    freshness_required: true,
});

export type project_world_level = 'tenant' | 'organization' | 'project' | project_world_kind;

export const normalize_project_contract = (input?: Partial<ProjectMemoryContract> | null): ProjectMemoryContract => {
    const normalized = default_project_contract();
    if (!input || typeof input !== 'object' || Array.isArray(input)) return normalized;
    for (const key of Object.keys(normalized) as Array<keyof ProjectMemoryContract>) {
        if (typeof input[key] === 'boolean') normalized[key] = input[key] as boolean;
    }
    return normalized;
};

// Tenant and organization worlds are shared hierarchy containers, not project-agent scope. Their
// contracts keep user/team visibility and citation/freshness rules, but no project-agent capability.
export const project_contract_for_level = (contract: Partial<ProjectMemoryContract> | undefined, level: project_world_level): ProjectMemoryContract => {
    const normalized = normalize_project_contract(contract);
    if (level !== 'tenant' && level !== 'organization') return normalized;
    return {
        ...normalized,
        visible_to_project_agents: false,
        use_for_code_generation: false,
        use_for_planning: false,
        use_for_debugging: false,
        use_for_decision_making: false,
    };
};

export const project_permission = (project_id: string): connector_permission => ({
    scope: 'project', user_ids: [], team_ids: [], project_ids: [project_id], source_id: null, inherited: true,
    raw: { project_id },
});

export function project_contract_to_memory(contract: ProjectMemoryContract, project_id: string): Partial<Contract> {
    const normalized = normalize_project_contract(contract);
    return {
        use_for_reasoning: normalized.visible_to_project_agents && (normalized.use_for_code_generation || normalized.use_for_planning || normalized.use_for_debugging || normalized.use_for_decision_making),
        use_for_personalization: normalized.visible_to_user || normalized.visible_to_team,
        use_for_prediction: normalized.use_for_planning,
        use_for_associative_recall: true,
        requires_grounding: normalized.requires_source_citation,
        expires_if_unconfirmed: normalized.freshness_required,
        privacy_level: 'private',
        source_required: normalized.requires_source_citation,
        source_permission: {
            scope: 'project', user_ids: [], team_ids: [], project_ids: [project_id], source_id: null,
        },
    };
}

export function project_hierarchy(config: project_config, contract: ProjectMemoryContract, at: number): planned_world[] {
    const organization_id = config.organization_id ?? config.tenant_id;
    const stored_contract = normalize_project_contract(contract);
    // Each hierarchy level maps its own contract: shared tenant/organization worlds cannot expose
    // project-agent reasoning, while the project root and its kind worlds carry the project contract.
    const shared_contracts = project_contract_to_memory(project_contract_for_level(stored_contract, 'tenant'), config.project_id);
    const project_contracts = project_contract_to_memory(project_contract_for_level(stored_contract, 'project'), config.project_id);
    const tenant_key = `tenant:${config.tenant_id}`;
    const organization_key = `organization:${organization_id}`;
    const project_key = `project:${config.project_id}`;
    return [
        { key: tenant_key, name: config.tenant_id, parent_key: null, zone: 'mixed', contracts: shared_contracts, metadata: { hierarchy: 'tenant', tenant_id: config.tenant_id }, created_at: at },
        { key: organization_key, name: organization_id, parent_key: tenant_key, zone: 'mixed', contracts: shared_contracts, metadata: { hierarchy: 'organization', tenant_id: config.tenant_id, organization_id }, created_at: at },
        { key: project_key, name: config.name, parent_key: organization_key, zone: 'mixed', contracts: project_contracts, metadata: { hierarchy: 'project', tenant_id: config.tenant_id, organization_id, project_id: config.project_id, description: config.description ?? '', contract: stored_contract }, created_at: at },
        ...project_world_kinds.map((kind): planned_world => ({
            key: `project:${config.project_id}:${kind}`,
            name: kind.replace(/_/g, ' '),
            parent_key: project_key,
            zone: kind === 'agent_sessions' ? 'endocortex' : 'mixed',
            contracts: project_contracts,
            metadata: { hierarchy: kind, tenant_id: config.tenant_id, organization_id, project_id: config.project_id },
            created_at: at,
        })),
    ];
}