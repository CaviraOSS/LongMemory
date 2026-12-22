import type { route_handler } from '../app.js';
import { api_error } from '../middleware/errors.js';
import { narrow_permission } from './default_permission.js';

export const space_export_route: route_handler = async ({ query, header_space, catalog, identity, runtime, config }) => {
    const requested = query.get('space') ?? header_space ?? runtime.space_id;
    const resolved = catalog.resolve_requested(identity, requested, 'read');
    if (resolved === 'all') throw new api_error(400, 'invalid_space', 'select one space');
    const space = resolved[0];
    if (space.role !== 'owner' && space.role !== 'admin') throw new api_error(403, 'space_forbidden', 'space administration requires an owner or admin');
    const limit_text = query.get('limit') ?? '100';
    const audit_text = query.get('audit_after') ?? '0';
    const node_text = query.get('node_after') ?? '0';
    if (!/^\d+$/.test(limit_text) || !/^\d+$/.test(audit_text) || !/^\d+$/.test(node_text)) throw new api_error(400, 'validation_error', 'limit and cursors must be non-negative integers');
    const limit = Number(limit_text);
    const audit_after = Number(audit_text);
    const node_after = Number(node_text);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(audit_after) || !Number.isSafeInteger(node_after)) throw new api_error(400, 'validation_error', 'invalid export cursor or limit');
    for (const key of ['node_done', 'audit_done']) if (query.has(key) && query.get(key) !== '1') throw new api_error(400, 'validation_error', `${key} must be 1`);
    const child = runtime.for_space(space.id);
    const result = await child.memory.exportSpaceRecords({
        limit, audit_after, node_after, node_done: query.get('node_done') === '1', audit_done: query.get('audit_done') === '1',
        unrestricted: !config.control_db_path,
        permission_context: narrow_permission(runtime, space, undefined),
    });
    return { data: { space: space.id, ...result } };
};
