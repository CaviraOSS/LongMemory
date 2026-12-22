/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/server/routes/timeline.ts
 *  usage : reads the historical timeline in one space or across spaces
 */


import type { timeline_params } from '../../core/create_memory.js';
import type { Timeline, TimelineEntry } from '../../core/recall/timeline_builder.js';
import type { space_descriptor } from '../../control/space_catalog.js';
import { asset_node_filter } from '../../mcp/security/permissions.js';
import type { permission_context_input } from '../middleware/errors.js';
import { default_permission } from './default_permission.js';
import type { route_handler } from '../app.js';
import { api_error } from '../middleware/errors.js';

const time = (query: URLSearchParams, key: string) => {
    const raw = query.get(key);
    if (raw === null) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new api_error(400, 'validation_error', `${key} must be a finite number`);
    return value;
};

const page_integer = (query: URLSearchParams, key: string) => {
    const raw = query.get(key);
    if (raw === null) return undefined;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value)) {
        throw new api_error(400, 'validation_error', `${key} must be a non-negative safe integer`);
    }
    return value;
};

const primary_facet = ({ node }: TimelineEntry) =>
    Object.entries(node.facets).find(([, value]) => value !== null)?.[0] ?? 'semantic';

const entry_page = (entries: TimelineEntry[], limit: number, offset: number, sector?: string, order?: string) => {
    const matching = sector === undefined ? entries : entries.filter((entry) => primary_facet(entry) === sector);
    const ordered = order === 'reverse' ? [...matching].reverse() :
        order === 'salience' ? [...matching].sort((a, b) => b.node.state.salience - a.node.state.salience) : matching;
    return {
        timeline: { entries: ordered.slice(offset, offset + limit) },
        page: { limit, offset, total: matching.length },
    };
};

const summarize = (entries: TimelineEntry[], now: number) => {
    const recent_cutoff = now - 86_400_000;
    let recent = 0;
    let salience_sum = 0;
    const sectors = new Map<string, { hour: string; sort_key: string; primary_sector: string; count: number }>();
    for (const entry of entries) {
        if (entry.observed_at > recent_cutoff) recent++;
        salience_sum += entry.node.state.salience;

        const recorded = new Date(entry.recorded_at);
        if (!Number.isFinite(recorded.getTime())) continue;
        const hour = recorded.toISOString().slice(0, 13);
        const primary_sector = primary_facet(entry);
        const key = `${hour}:${primary_sector}`;
        const group = sectors.get(key);
        if (group) group.count++;
        else sectors.set(key, {
            hour: `${hour.slice(5, 10)} ${hour.slice(11, 13)}:00`,
            sort_key: hour,
            primary_sector,
            count: 1,
        });
    }
    return {
        total: entries.length,
        recent,
        average_salience: entries.length ? salience_sum / entries.length : 0,
        sectors: [...sectors.values()].sort((a, b) => a.sort_key.localeCompare(b.sort_key)),
    };
};

const merge_entries = (entries: TimelineEntry[]) =>
    [...new Map(entries.map((entry) => [entry.id, entry])).values()].sort((a, b) => b.recorded_at - a.recorded_at || a.id.localeCompare(b.id));

const unique_nodes = (groups: Array<Array<{ id: string }>>) => {
    const seen = new Map<string, { id: string }>();
    for (const group of groups) for (const node of group) seen.set(node.id, node);
    return [...seen.values()];
};

const merge_timelines = (entries: TimelineEntry[], timelines: Timeline[]): Timeline => ({
    entries: merge_entries(entries),
    chains: timelines.flatMap((timeline) => timeline.chains),
    world_truth_at_time: unique_nodes(timelines.map((timeline) => timeline.world_truth_at_time)) as Timeline['world_truth_at_time'],
    agent_belief_at_time: unique_nodes(timelines.map((timeline) => timeline.agent_belief_at_time)) as Timeline['agent_belief_at_time'],
    current_truth: unique_nodes(timelines.map((timeline) => timeline.current_truth)) as Timeline['current_truth'],
});

export const timeline_route: route_handler = async ({ config, query, runtime, identity, header_space }) => {
    const names = query.getAll('entity_names').flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);
    const permission_user_id = query.get('permission_user_id') ?? undefined;
    const team_ids = query.getAll('permission_team_ids').flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);
    const project_ids = query.getAll('permission_project_ids').flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);
    const source_ids = query.getAll('permission_source_ids').flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);
    const allow_private = query.get('permission_allow_private') === 'true';
    const has_permission_context = Boolean(permission_user_id || team_ids.length || project_ids.length || source_ids.length || query.has('permission_allow_private'));
    const permission_context: permission_context_input | undefined = has_permission_context ? {
        user_id: permission_user_id,
        team_ids: team_ids.length ? team_ids : undefined,
        project_ids: project_ids.length ? project_ids : undefined,
        source_ids: source_ids.length ? source_ids : undefined,
        allow_private: allow_private || undefined,
    } : undefined;
    if (config.control_db_path && permission_user_id && permission_user_id !== identity.user_id) {
        throw new api_error(403, 'identity_mismatch', 'user_id does not match the authenticated identity');
    }
    const narrowed = (space: space_descriptor): permission_context_input | undefined => {
        const personal = space.id === 'personal';
        const base = !permission_context ? default_permission(runtime)
            : !config.control_db_path ? permission_context
                : {
                    ...permission_context,
                    project_ids: permission_context.project_ids?.filter((id) => id === runtime.resolve_project_id()),
                    source_ids: [],
                    user_id: identity.user_id,
                    team_ids: permission_context.team_ids?.filter((team_id) => new Set(identity.teams.map((team) => team.team_id)).has(team_id)),
                    allow_private: permission_context.allow_private === true && personal ? true : undefined,
                };
        // Asset ACLs are server-side, so a caller-supplied permission context cannot drop them.
        return { ...base, node_allowed: asset_node_filter(runtime.for_space(space.id).access) };
    };
    const limit = page_integer(query, 'limit');
    const offset = page_integer(query, 'offset') ?? 0;
    const sector = query.get('sector') || undefined;
    const order = query.get('order') ?? undefined;
    const summary = query.get('view') === 'summary';
    if (query.has('view') && !summary) {
        throw new api_error(400, 'validation_error', 'view must be summary');
    }
    if (order !== undefined && order !== 'reverse' && order !== 'salience') {
        throw new api_error(400, 'validation_error', 'order must be reverse or salience');
    }
    if (limit === undefined && (query.has('offset') || sector !== undefined || order !== undefined)) {
        throw new api_error(400, 'validation_error', 'offset, sector, and order require limit');
    }
    if (summary && limit !== undefined) {
        throw new api_error(400, 'validation_error', 'summary and pagination cannot be combined');
    }
    const input: timeline_params = {
        text: query.get('text') ?? undefined,
        now: time(query, 'now'),
        valid_time: time(query, 'valid_time'),
        recorded_time: time(query, 'recorded_time'),
        world_id: query.get('world_id') ?? undefined,
        project_id: query.get('project_id') || undefined,
        entity_names: names.length ? names : undefined,
    };
    const project = (entries: TimelineEntry[]) => {
        if (summary) return { summary: summarize(entries, input.now ?? Date.now()) };
        if (limit !== undefined) return entry_page(entries, limit, offset, sector, order);
        return undefined;
    };
    const requested = query.get('space') ?? header_space ?? undefined;
    const scopes = runtime.read_scopes(requested);

    if (scopes === 'all') {
        const results = [];
        for (const space of runtime.spaces) {
            const result = await runtime.for_space(space.id).memory.getTimeline({ ...input, permission_context: narrowed(space) });
            results.push({ space, result });
        }
        const entries = results.flatMap(({ result }) => result.timeline.entries);
        const spaces = results.map(({ space }) => ({ space: space.id, space_label: space.label }));
        if (summary || limit !== undefined) {
            return { data: { ...project(merge_entries(entries)), space: 'all', spaces } };
        }
        return {
            data: {
                space: 'all',
                spaces,
                timeline: merge_timelines(entries, results.map(({ result }) => result.timeline)),
                trace: {
                    query: input.text ?? '',
                    now: input.now ?? Date.now(),
                    valid_time: input.valid_time,
                    recorded_time: input.recorded_time,
                    entries: results.flatMap(({ result }) => result.trace.entries),
                    chains: results.flatMap(({ result }) => result.trace.chains),
                    retrieved: results.reduce((total, { result }) => total + result.trace.retrieved, 0),
                    relevant: results.reduce((total, { result }) => total + result.trace.relevant, 0),
                },
            },
        };
    }

    const space = scopes[0];
    const result = await runtime.for_space(space.id).memory.getTimeline({ ...input, permission_context: narrowed(space) });
    const data = project(result.timeline.entries) ?? result;
    return { data: { ...data, space: space.id, space_label: space.label } };
};
