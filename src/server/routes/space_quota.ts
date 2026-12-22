import type { route_handler } from '../app.js';
import { api_error, expect_record } from '../middleware/errors.js';

export const space_quota_route: route_handler = async ({ query, header_space, catalog, identity, runtime, request, body }) => {
    const requested = query.get('space') ?? header_space ?? runtime.space_id;
    const resolved = catalog.resolve_requested(identity, requested, 'read');
    if (resolved === 'all') throw new api_error(400, 'invalid_space', 'select one space');
    const space = resolved[0];
    if (space.role !== 'owner' && space.role !== 'admin') throw new api_error(403, 'space_forbidden', 'space administration requires an owner or admin');
    const memory = catalog.memory_for(space);
    if (request.method === 'PUT') {
        if (!space.writable) throw new api_error(403, 'space_forbidden', 'space is read-only');
        const value = expect_record(body);
        for (const key of ['memories', 'embeddings']) {
            const field = value[key];
            if (field !== null && (typeof field !== 'number' || !Number.isSafeInteger(field) || field < 0)) throw new api_error(400, 'validation_error', `${key} must be a non-negative integer or null`);
        }
        await memory.setSpaceQuota({ memories: value.memories as number | null, embeddings: value.embeddings as number | null });
    }
    return { data: { space: space.id, ...await memory.getSpaceQuota() } };
};
