import type { route_handler } from '../app.js';
import { resolve_project } from '../../mcp/security/permissions.js';
import { api_error, expect_record, optional_string, required_string } from '../middleware/errors.js';

export const manage_project_memory_route: route_handler = async ({ body, runtime, header_space }) => {
    const input = expect_record(body);
    const action = required_string(input, 'action');
    if (action !== 'archive' && action !== 'dismiss_conflict') throw new api_error(400, 'validation_error', 'action must be archive or dismiss_conflict');
    optional_string(input, 'space');
    optional_string(input, 'project_id');
    const id = required_string(input, action === 'archive' ? 'memory_id' : 'edge_id');
    const space = runtime.write_scope(typeof input.space === 'string' ? input.space : header_space ?? undefined);
    const child = runtime.for_space(space.id);
    if (child.access.read_only) throw new api_error(403, 'forbidden', 'Space is read-only');
    const project_id = child.resolve_project_id(resolve_project(child.access, typeof input.project_id === 'string' ? input.project_id : undefined));
    const manager = await child.find_project(project_id);
    if (!manager) throw new api_error(404, 'not_found', 'Project not found');
    try {
        if (action === 'archive') await manager.archiveMemory(project_id, id);
        else await manager.dismissConflict(project_id, id);
    } catch (error) {
        if (error instanceof Error && /^(?:memory|conflict) not found:/.test(error.message)) throw new api_error(404, 'not_found', error.message);
        throw error;
    }
    return { status: 200, data: { ok: true, project_id, space: space.id, action } };
};
