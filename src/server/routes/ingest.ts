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
 *  file  : src/server/routes/ingest.ts
 *  usage : accepts a memory event in a writable space
 */


import type { memory_event } from '../../core/create_memory.js';
import { normalize_contract_override } from '../../core/engine/ingest_engine.js';
import { assert_write_allowed, resolve_project, resolve_user } from '../../mcp/security/permissions.js';
import type { route_handler } from '../app.js';
import { api_error, expect_record, optional_array, optional_boolean, optional_number, optional_record, optional_string, required_string } from '../middleware/errors.js';

const facets = new Set(['episodic', 'semantic', 'procedural', 'emotional', 'reflective']);

const contract_keys = new Set([
    'use_for_reasoning', 'use_for_personalization', 'use_for_prediction', 'use_for_emotional_context',
    'use_for_associative_recall', 'requires_grounding', 'expires_if_unconfirmed', 'source_required',
    'preserve_exact_language', 'translation_allowed', 'transliteration_allowed',
    'privacy_level', 'max_valid_duration', 'source_permission',
]);
const source_permission_keys = new Set(['scope', 'user_ids', 'team_ids', 'project_ids', 'source_id']);

const forbidden_metadata = new Set([
    'project_id', 'project_event_kind', 'user_id', 'visibility', 'owner_id', 'source_permission',
    'contract', 'event_kind', 'kind', 'resolved_entities', 'hierarchy', 'tenant_id',
    'organization_id', 'world_id', 'linked_connector_id', 'source_snapshot_ref',
    '__proto__', 'constructor', 'prototype',
]);
const forbidden_metadata_prefixes = ['asset_', 'skill_', 'acl', 'bindings', 'binding_', 'project_'];

function reject_metadata(metadata: Record<string, unknown>): void {
    for (const key of Object.keys(metadata)) {
        if (forbidden_metadata.has(key) || forbidden_metadata_prefixes.some((prefix) => key.startsWith(prefix))) {
            throw new api_error(400, 'validation_error', `metadata.${key} is reserved`);
        }
    }
}

function validate_contract(value: Record<string, unknown>): memory_event['contract'] {
    for (const key of Object.keys(value)) {
        if (!contract_keys.has(key)) throw new api_error(400, 'validation_error', `contract.${key} is not a supported override`);
    }
    const source_permission = value.source_permission;
    if (source_permission !== undefined && source_permission !== null) {
        if (!source_permission || typeof source_permission !== 'object' || Array.isArray(source_permission)) {
            throw new api_error(400, 'validation_error', 'contract.source_permission must be an object or null');
        }
        for (const key of Object.keys(source_permission)) {
            if (!source_permission_keys.has(key)) {
                throw new api_error(400, 'validation_error', `contract.source_permission.${key} is not supported`);
            }
        }
    }
    try {
        return normalize_contract_override(value);
    } catch (error) {
        throw new api_error(400, 'validation_error', error instanceof Error ? error.message : 'invalid contract');
    }
}

export const ingest_route: route_handler = async ({ body, config, runtime, header_space }) => {
    const input = expect_record(body);
    if (input.world_id !== undefined) throw new api_error(400, 'validation_error', 'world_id cannot be set by REST ingest');
    if (input.world !== undefined) throw new api_error(400, 'validation_error', 'world cannot be set by REST ingest');
    optional_string(input, 'user_id');
    optional_string(input, 'space');
    optional_string(input, 'project_id');
    required_string(input, 'text');
    for (const key of ['id', 'zone', 'grounding_ref', 'facet_hint']) optional_string(input, key);
    if (input.facet_hint !== undefined && !facets.has(input.facet_hint as string)) throw new api_error(400, 'validation_error', 'facet_hint must be episodic, semantic, procedural, emotional, or reflective');
    for (const key of ['at', 'observed_at', 'valid_from']) optional_number(input, key);
    optional_number(input, 'valid_to', true);
    optional_boolean(input, 'external');
    optional_array(input, 'tags', 'string');
    optional_array(input, 'vector', 'number');
    optional_array(input, 'entity_hints');
    for (const key of ['source', 'contract', 'metadata']) optional_record(input, key);
    const metadata = { ...(input.metadata as Record<string, unknown> | undefined) };
    reject_metadata(metadata);
    const requested = typeof input.space === 'string' ? input.space : header_space ?? undefined;
    const space = runtime.write_scope(requested);
    const child = runtime.for_space(space.id);
    assert_write_allowed(child.access, 'longmemory_ingest');
    if (typeof input.project_id === 'string') {
        if (!input.project_id.trim()) throw new api_error(400, 'validation_error', 'project_id must not be empty');
        const requested_project = resolve_project(child.access, input.project_id.trim());
        if (child.access.project_id && requested_project !== child.access.project_id) {
            throw new api_error(403, 'permission_denied', 'project_id does not match the server project scope');
        }
        metadata.project_id = requested_project ?? input.project_id.trim();
    }
    const contract = input.contract === undefined ? undefined : validate_contract(input.contract as Record<string, unknown>);
    const requested_user = typeof input.user_id === 'string' ? input.user_id : undefined;
    const user_id = config.control_db_path ? resolve_user(child.access, requested_user) : requested_user ?? child.access.user_id;
    const event: memory_event = {
        user_id,
        text: required_string(input, 'text'),
        ...(input.id !== undefined ? { id: input.id as string } : {}),
        ...(input.zone !== undefined ? { zone: input.zone as memory_event['zone'] } : {}),
        ...(input.grounding_ref !== undefined ? { grounding_ref: input.grounding_ref as string } : {}),
        ...(input.facet_hint !== undefined ? { facet_hint: input.facet_hint as memory_event['facet_hint'] } : {}),
        ...(input.at !== undefined ? { at: input.at as number } : {}),
        ...(input.observed_at !== undefined ? { observed_at: input.observed_at as number } : {}),
        ...(input.valid_from !== undefined ? { valid_from: input.valid_from as number } : {}),
        ...(input.valid_to !== undefined ? { valid_to: input.valid_to as number | null } : {}),
        ...(input.external !== undefined ? { external: input.external as boolean } : {}),
        ...(input.tags !== undefined ? { tags: input.tags as string[] } : {}),
        ...(input.vector !== undefined ? { vector: input.vector as number[] | null } : {}),
        ...(input.entity_hints !== undefined ? { entity_hints: input.entity_hints as memory_event['entity_hints'] } : {}),
        ...(input.source !== undefined ? { source: input.source as memory_event['source'] } : {}),
        ...(contract !== undefined ? { contract } : {}),
        ...(Object.keys(metadata).length ? { metadata } : {}),
    };
    const result = await child.memory.ingest(event);
    return { status: 201, data: { ...result, space: space.id, space_label: space.label } };
};
