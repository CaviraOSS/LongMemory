/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ `/ __ `/ __ `/ /|_/ / _ / __ `__ / __ / ___/ / / /
*   / /___/ /_/ / / / /_/ / / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/ /____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2022  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/mcp/tools/read_tools.test.ts
*  usage : verifies read tools stay space-aware and never create projects from reads
*/

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create_space_catalog, type catalog_identity } from '../../control/space_catalog.js';
import { control_db } from '../../control/control_db.js';
import { createMemory } from '../../core/create_memory.js';
import { default_associative_policy } from '../../core/recall/associative_recall.js';
import { project_permission } from '../../core/project/project_world.js';
import { mcp_runtime } from '../runtime.js';
import { register_ingest_tool } from './ingest.js';
import { recall_k, register_recall_tool } from './recall.js';
import { register_project_context_tool } from './project_context.js';
import { register_match_skills_tool } from './match_skills.js';
import { register_asset_catalog_tool } from './asset_catalog.js';
import { register_code_graph_tool } from './code_graph.js';
import { register_report_conflicts_tool } from './report_conflicts.js';

type captured = { name: string; handler: (input: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }> };

const capture_server = () => {
    const tools: captured[] = [];
    const server = {
        registerTool(name: string, _config: unknown, handler: captured['handler']) {
            tools.push({ name, handler });
        },
    };
    return { server: server as any, tools };
};

const fixture = () => {
    const directory = mkdtempSync(join(tmpdir(), 'longmemory-read-tools-'));
    const db = new control_db(join(directory, 'control.db'));
    db.create_user({ id: 'alice', display_name: 'Alice' });
    db.create_team({ id: 'core', name: 'Core' });
    db.create_team({ id: 'readers', name: 'Readers' });
    db.add_member('core', 'alice', 'admin');
    db.add_member('readers', 'alice', 'viewer');
    const alice_token = db.create_token({ user_id: 'alice', label: 'alice-read' }).token;
    const catalog = create_space_catalog({ db_path: join(directory, 'memory.db'), tenant_id: 'default', control: db, memory: {} });
    const auth = catalog.authenticate_token(alice_token);
    if (!auth.ok) throw new Error(`authentication failed: ${auth.code}`);
    const identity: catalog_identity = auth.identity;
    return {
        catalog, identity,
        runtime: (space_id?: string, space_explicit = false) => new mcp_runtime({
            catalog, identity, tenant_id: 'default',
            ...(space_id ? { space_id } : {}),
            space_explicit,
        }),
        close: async () => {
            await catalog.close();
            db.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
};

const parse = (result: { content: Array<{ text: string }> }): any => JSON.parse(result.content[0].text);

test('recall with space all tags each space and reports missing projects', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_recall_tool(server, runtime);
    const handler = tools.find((tool) => tool.name === 'longmemory_recall')!.handler;

    const result = parse(await handler({ query: 'deploy', mode: 'historical', space: 'all', token_budget: 256 }));
    assert.equal(result.space, 'all');
    assert.deepEqual(result.spaces.map((entry: any) => entry.space), ['personal', 'team:core', 'team:readers']);
    assert.ok(result.spaces.every((entry: any) => entry.project_missing === true));

    const worlds = await runtime.memory.listWorlds();
    assert.equal(worlds.filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await f.close();
});

test('single-space recall includes space and space_label', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_recall_tool(server, runtime);
    const handler = tools.find((tool) => tool.name === 'longmemory_recall')!.handler;

    const result = parse(await handler({ query: 'deploy', mode: 'historical', space: 'team:core', token_budget: 256 }));
    assert.equal(result.space, 'team:core');
    assert.equal(result.space_label, 'Core');
    assert.equal(result.project_missing, true);
    await f.close();
});

test('project_context on a missing project returns project_missing and creates no worlds', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_project_context_tool(server, runtime);
    const handler = tools.find((tool) => tool.name === 'longmemory_project_context')!.handler;

    const result = parse(await handler({ task: 'ship it', mode: 'coding', space: 'personal', token_budget: 256 }));
    assert.equal(result.project_missing, true);
    assert.equal(result.space, 'personal');
    assert.deepEqual(result.open_tasks, []);
    assert.equal((await runtime.memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await f.close();
});

test('project_context with space all reports every space without creating worlds', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_project_context_tool(server, runtime);
    const handler = tools.find((tool) => tool.name === 'longmemory_project_context')!.handler;

    const result = parse(await handler({ task: 'ship it', mode: 'coding', space: 'all', token_budget: 256 }));
    assert.equal(result.space, 'all');
    assert.deepEqual(result.spaces.map((entry: any) => entry.space), ['personal', 'team:core', 'team:readers']);
    assert.ok(result.spaces.every((entry: any) => entry.project_missing === true));
    assert.equal((await runtime.memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await f.close();
});

test('match_skills, asset_catalog, code_graph, and report_conflicts return empty shapes on a missing project', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_match_skills_tool(server, runtime);
    register_asset_catalog_tool(server, runtime);
    register_code_graph_tool(server, runtime);
    register_report_conflicts_tool(server, runtime);

    const call = async (name: string, input: Record<string, unknown>) =>
        parse(await tools.find((tool) => tool.name === name)!.handler(input));

    const skills = await call('longmemory_match_skills', { query: 'deploy', space: 'personal' });
    assert.equal(skills.project_missing, true);
    assert.deepEqual(skills.matches, []);

    const assets = await call('longmemory_asset_catalog', { action: 'list', space: 'personal' });
    assert.equal(assets.project_missing, true);
    assert.deepEqual(assets.assets, []);

    const symbols = await call('longmemory_code_graph', { action: 'search', query: 'main', space: 'personal' });
    assert.equal(symbols.project_missing, true);
    assert.deepEqual(symbols.symbols, []);

    const conflicts = await call('longmemory_report_conflicts', { space: 'personal' });
    assert.equal(conflicts.project_missing, true);
    assert.deepEqual(conflicts.conflicts, []);
    assert.equal(conflicts.count, 0);

    assert.equal((await runtime.memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await f.close();
});

test('project_context resolves an omitted or current project id to the cwd project', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const cwd_project = runtime.resolve_project_id();
    await runtime.project(cwd_project);
    const { server, tools } = capture_server();
    register_project_context_tool(server, runtime);
    const handler = tools.find((tool) => tool.name === 'longmemory_project_context')!.handler;

    for (const input of [{}, { project_id: 'current' }]) {
        const result = parse(await handler({ ...input, task: 'ship it', mode: 'coding', space: 'personal', token_budget: 256 }));
        assert.equal(result.project_id, cwd_project);
        assert.equal(result.project_missing, undefined);
        assert.equal(result.ok, true);
    }
    await f.close();
});

test('project_context with space all returns a full view per space and splits the budget', async () => {
    const f = fixture();
    const runtime = f.runtime();
    await runtime.project('release');
    await runtime.for_space('team:core').project('release');
    const { server, tools } = capture_server();
    register_project_context_tool(server, runtime);
    const handler = tools.find((tool) => tool.name === 'longmemory_project_context')!.handler;

    const result = parse(await handler({ project_id: 'release', task: 'ship it', mode: 'coding', space: 'all', token_budget: 2048 }));
    assert.equal(result.space, 'all');
    assert.equal(result.spaces.length, 3);
    const [personal, core, readers] = result.spaces;
    for (const entry of [personal, core]) {
        assert.equal(entry.ok, true);
        assert.equal(entry.schema, 'longmemory.project-context.v1');
        assert.equal(entry.project_id, 'release');
        assert.equal(entry.task, 'coding: ship it');
        assert.equal(entry.project_missing, undefined);
        assert.equal(entry.debug_trace.mode, 'coding');
        assert.equal(typeof entry.debug_trace.cwd, 'string');
        // 2048 split three ways, not the whole budget spent per space.
        assert.equal(entry.debug_trace.token_budget, 682);
    }
    assert.equal(personal.space, 'personal');
    assert.equal(core.space, 'team:core');
    assert.equal(readers.space, 'team:readers');
    assert.equal(readers.project_missing, true);
    assert.equal(readers.project_id, 'release');
    await f.close();
});

test('a viewer can call every read tool without writing', async () => {
    const f = fixture();
    const runtime = f.runtime();
    const { server, tools } = capture_server();
    register_recall_tool(server, runtime);
    register_project_context_tool(server, runtime);
    register_match_skills_tool(server, runtime);
    register_asset_catalog_tool(server, runtime);
    register_code_graph_tool(server, runtime);
    register_report_conflicts_tool(server, runtime);

    const viewer = runtime.for_space('team:readers');
    assert.equal(viewer.access.read_only, true);
    const call = async (name: string, input: Record<string, unknown>) =>
        parse(await tools.find((tool) => tool.name === name)!.handler(input));

    const results = [
        await call('longmemory_recall', { query: 'deploy', mode: 'historical', space: 'team:readers' }),
        await call('longmemory_project_context', { task: 'ship', mode: 'coding', space: 'team:readers' }),
        await call('longmemory_match_skills', { query: 'deploy', space: 'team:readers' }),
        await call('longmemory_asset_catalog', { action: 'list', space: 'team:readers' }),
        await call('longmemory_code_graph', { action: 'search', query: 'main', space: 'team:readers' }),
        await call('longmemory_report_conflicts', { space: 'team:readers' }),
    ];
    assert.ok(results.every((result) => result.project_missing === true));
    assert.equal((await runtime.memory.listWorlds()).filter((world) => world.metadata.hierarchy === 'project').length, 0);
    await f.close();
});

// The ingest and recall tools registered on a runtime, by default an in-memory one for project demo.
const recall_runtime = (runtime = new mcp_runtime({ user_id: 'agent', project_id: 'demo' })) => {
    const { server, tools } = capture_server();
    register_ingest_tool(server, runtime);
    register_recall_tool(server, runtime);
    const ingest = tools.find((tool) => tool.name === 'longmemory_ingest')!.handler;
    const recall = tools.find((tool) => tool.name === 'longmemory_recall')!.handler;
    // Stores the numbered checklist steps from up to, but not including, to.
    const ingest_steps = async (from: number, to: number) => {
        for (let index = from; index < to; index++) {
            await ingest({ text: `Deploy checklist step ${index}: verify release artifact ${index} before tagging.`, source: 'test' });
        }
    };
    return { runtime, ingest, recall, ingest_steps };
};

test('recall passes a bounded k so a missing limit cannot rank the whole store', async () => {
    const { runtime, recall, ingest_steps } = recall_runtime();
    await ingest_steps(0, 1);
    const seen: Array<number | undefined> = [];
    const memory = runtime.memory;
    const original = memory.recall.bind(memory);
    memory.recall = (async (query: { k?: number }) => {
        seen.push(query.k);
        return original(query as never);
    }) as typeof memory.recall;

    await recall({ query: 'deploy', mode: 'strict', token_budget: 256 });
    await recall({ query: 'deploy', mode: 'associative', token_budget: 1024 });
    await recall({ query: 'deploy', mode: 'strict', token_budget: 8192 });

    assert.deepEqual(seen, [recall_k(256), recall_k(1024), recall_k(8192)]);
    assert.deepEqual(seen, [8, 16, 32]);
    await runtime.close();
});

test('recall returns only the ids and scores of the memories its budgeted context includes', async () => {
    const { runtime, recall, ingest_steps } = recall_runtime();
    await ingest_steps(0, 40);

    const result = parse(await recall({ query: 'deploy checklist release artifact', mode: 'associative', token_budget: 128 }));
    const context_ids = result.context.items.map((node: { id: string }) => node.id);
    const item_ids = result.items.map((item: { node: { id: string } }) => item.node.id);
    assert.ok(context_ids.length > 0 && context_ids.length < 40, `a 128-token budget should fit a few memories, not ${context_ids.length}`);
    assert.deepEqual([...item_ids].sort(), [...context_ids].sort(), 'the response must carry exactly the memories in its context');
    for (const item of result.items) {
        assert.deepEqual(Object.keys(item).sort(), ['node', 'score'], 'an item carries its id and score, not the full record');
        assert.deepEqual(Object.keys(item.node), ['id']);
    }
    for (const node of result.context.items) {
        assert.deepEqual(Object.keys(node), ['id'], 'context.text already carries the text of each context memory');
    }
    await runtime.close();
});

// A project with an external fact and an agent belief grounded on it, so world_grounded recall
// has a memory to accept. MCP ingest writes only exocortex facts, hence the direct ingests.
const grounded_runtime = async () => {
    const { runtime, ingest, recall } = recall_runtime();
    await ingest({ text: 'The release artifact is verified before tagging.', source: 'test' });
    const world_id = (await runtime.project('demo')).getProject('demo').root_world_id;
    const source_permission = project_permission('demo');
    await runtime.memory.ingest({
        user_id: 'agent', text: 'The release artifact is signed before tagging.', world_id, external: true,
        source: { id: 'ci', kind: 'api', reliability: 0.9 }, grounding_ref: 'fact:release-signing', contract: { source_permission },
    });
    const belief = await runtime.memory.ingest({
        user_id: 'agent', text: 'I believe the release artifact is signed before tagging.', world_id,
        grounding_ref: 'fact:release-signing', contract: { source_permission },
    });
    return { runtime, recall, belief_id: belief.node.id };
};

test('every ranked recall mode returns the score of each memory its context includes', async () => {
    const { runtime, recall } = await grounded_runtime();
    for (const mode of ['strict', 'associative', 'world_grounded']) {
        const result = parse(await recall({ query: 'release artifact signed', mode, token_budget: 256 }));
        assert.ok(result.items.length > 0, `${mode} recall should return the fixture's memories`);
        for (const item of result.items) {
            assert.equal(typeof item.score, 'number', `${mode} recall dropped the score of ${item.node.id}`);
        }
    }
    await runtime.close();
});

test('world-grounded recall keeps each memory\'s grounding fields but not its record', async () => {
    const { runtime, recall, belief_id } = await grounded_runtime();
    const result = parse(await recall({ query: 'release artifact signed', mode: 'world_grounded', token_budget: 256 }));
    const belief = result.items.find((item: { node: { id: string } }) => item.node.id === belief_id);
    assert.ok(belief, 'the grounded belief should be in the context');
    assert.deepEqual(Object.keys(belief).sort(), ['fact_ref', 'freshness', 'node', 'reconciliation', 'score']);
    assert.deepEqual(Object.keys(belief.node), ['id'], 'context.text already carries the belief, so its record is left out');
    assert.equal(belief.fact_ref, 'fact:release-signing');
    assert.equal(belief.reconciliation, 'confirmed');
    const candidate = result.trace.candidates.find((entry: { memory_id: string }) => entry.memory_id === belief_id);
    assert.equal(belief.score, candidate.grounding_score, 'in world_grounded mode the score is the grounding score');
    await runtime.close();
});

test('recall with include_vectors returns the full records, vectors included, of the memories its context includes', async () => {
    const { runtime, recall, ingest_steps } = recall_runtime();
    await ingest_steps(0, 40);

    for (const mode of ['strict', 'associative']) {
        const result = parse(await recall({ query: 'deploy checklist release artifact', mode, token_budget: 128, include_vectors: true }));
        const context_ids = result.context.items.map((node: { id: string }) => node.id);
        const item_ids = result.items.map((item: { node: { id: string } }) => item.node.id);
        assert.ok(context_ids.length > 0 && context_ids.length < 40, `${mode}: a 128-token budget should fit a few memories, not ${context_ids.length}`);
        assert.deepEqual([...item_ids].sort(), [...context_ids].sort(), `${mode}: the response must carry exactly the memories in its context`);
        for (const item of result.items) {
            assert.equal(typeof item.node.content?.raw, 'string', `${mode}: include_vectors should return the full record of ${item.node.id}`);
            assert.ok(Array.isArray(item.node.vectors?.semantic) && item.node.vectors.semantic.length > 0, `${mode}: the record of ${item.node.id} should carry its vectors`);
            assert.equal(typeof item.score, 'number');
        }
    }
    await runtime.close();
});

test('compact associative recall keeps only the Hopfield weights of the memories its context includes', async () => {
    const memory = createMemory({
        store: 'memory',
        associative_policy: { flags: { ...default_associative_policy().flags, hopfield: true } },
    });
    const { runtime, recall, ingest_steps } = recall_runtime(new mcp_runtime({ user_id: 'agent', project_id: 'demo', memory }));
    await ingest_steps(0, 40);
    const query = { query: 'deploy checklist release artifact', mode: 'associative', token_budget: 128 };

    const compact = parse(await recall(query));
    const included = compact.context.items.map((node: { id: string }) => node.id).sort();
    assert.ok(compact.hopfield.weights.length > 0);
    assert.deepEqual(compact.hopfield.weights.map((item: { id: string }) => item.id).sort(), included);
    assert.equal(compact.hopfield.retrieved, undefined, 'a compact reply must not carry the full Hopfield vector');

    const full = parse(await recall({ ...query, include_vectors: true }));
    assert.ok(Array.isArray(full.hopfield.retrieved), 'include_vectors keeps the full Hopfield result');
    assert.ok(full.hopfield.weights.length > included.length);
    await runtime.close();
});

test('recall with space all and include_vectors returns full records from each space', async () => {
    const f = fixture();
    const { ingest, recall } = recall_runtime(f.runtime());
    await ingest({ project_id: 'release', text: 'Deploy checklist: verify the release artifact before tagging.', source: 'test', space: 'personal' });

    const result = parse(await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'strict', space: 'all', token_budget: 512, include_vectors: true }));
    assert.ok(result.items.length > 0, 'the personal space memory should be recalled');
    for (const item of result.items) {
        assert.ok(Array.isArray(item.node.vectors?.semantic) && item.node.vectors.semantic.length > 0, `the record of ${item.node.id} should carry its vectors`);
    }
    const compact = parse(await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'strict', space: 'all', token_budget: 512 }));
    for (const item of compact.items) assert.deepEqual(Object.keys(item.node), ['id'], 'without include_vectors items stay ids and scores');
    await f.close();
});

test('recall trace lists only the candidates its context includes, so the reply grows with the budget, not the store', async () => {
    const { runtime, recall, ingest_steps } = recall_runtime();
    const reply_sizes: number[] = [];
    let stored = 0;
    for (const store_size of [20, 120]) {
        await ingest_steps(stored, store_size);
        stored = store_size;
        for (const mode of ['strict', 'associative']) {
            const text = (await recall({ query: 'deploy checklist release artifact', mode, token_budget: 128 })).content[0].text;
            const result = JSON.parse(text);
            const context_ids = result.context.items.map((node: { id: string }) => node.id).sort();
            const trace_ids = result.trace.candidates.map((candidate: { id: string }) => candidate.id).sort();
            assert.deepEqual(trace_ids, context_ids, `${mode} trace over ${store_size} memories must list only the context's candidates`);
            assert.equal(result.trace.omitted_candidates, result.trace.retrieved - context_ids.length, `${mode}: the trace should count the candidates it leaves out`);
            if (mode === 'strict') reply_sizes.push(text.length);
        }
    }
    // Six times the memories may change which ids fill the context, not how many.
    assert.ok(reply_sizes[1] < reply_sizes[0] * 1.5, `strict reply grew from ${reply_sizes[0]} to ${reply_sizes[1]} characters with the store`);
    await runtime.close();
});

test('world-grounded recall trace lists only the candidates its context includes', async () => {
    const { runtime, recall, belief_id } = await grounded_runtime();
    const result = parse(await recall({ query: 'release artifact signed', mode: 'world_grounded', token_budget: 256 }));
    assert.deepEqual(result.trace.candidates.map((candidate: { memory_id: string }) => candidate.memory_id), [belief_id]);
    assert.equal(result.trace.omitted_candidates, 0);
    await runtime.close();
});

test('historical recall returns a timeline bounded by the budget, as ids and small fields', async () => {
    const { runtime, recall, ingest_steps } = recall_runtime();
    const reply_sizes: number[] = [];
    let stored = 0;
    for (const store_size of [20, 120]) {
        await ingest_steps(stored, store_size);
        stored = store_size;
        const text = (await recall({ query: 'deploy checklist release artifact', mode: 'historical', token_budget: 128 })).content[0].text;
        const result = JSON.parse(text);
        reply_sizes.push(text.length);
        const context_ids = result.context.items.map((node: { id: string }) => node.id).sort();
        assert.ok(context_ids.length > 0 && context_ids.length < store_size, `a 128-token budget should fit a few of ${store_size} memories, not ${context_ids.length}`);
        assert.deepEqual(result.timeline.entries.map((entry: { id: string }) => entry.id).sort(), context_ids, 'the timeline must carry exactly the memories in its context');
        assert.deepEqual(result.items.map((item: { node: { id: string } }) => item.node.id).sort(), context_ids);
        for (const entry of result.timeline.entries) {
            assert.equal(entry.node, undefined, 'a timeline entry carries its id, times and labels, not the full record');
            assert.equal(typeof entry.recorded_at, 'number');
            assert.equal(typeof entry.status, 'string');
        }
        for (const view of ['current_truth', 'world_truth_at_time', 'agent_belief_at_time']) {
            for (const node of result.timeline[view]) assert.deepEqual(Object.keys(node), ['id'], `${view} lists ids, not records`);
        }
        assert.equal(result.trace.omitted_entries, result.trace.relevant - context_ids.length, 'the trace should count the entries it leaves out');
    }
    assert.ok(reply_sizes[1] < reply_sizes[0] * 1.5, `historical reply grew from ${reply_sizes[0]} to ${reply_sizes[1]} characters with the store`);

    const full = parse(await recall({ query: 'deploy checklist release artifact', mode: 'historical', token_budget: 128, include_vectors: true }));
    assert.ok(full.timeline.entries.length > 0);
    for (const entry of full.timeline.entries) {
        assert.ok(Array.isArray(entry.node?.vectors?.semantic) && entry.node.vectors.semantic.length > 0, `include_vectors should return the record of ${entry.id}`);
    }
    await runtime.close();
});

test('recall honors explicit k overrides and leaves verbose recall unbounded when k is omitted', async () => {
    const { runtime, ingest, recall } = recall_runtime();
    await ingest({ text: 'Deploy checklist alpha: verify release artifact.', source: 'test' });
    const memory = runtime.memory;
    const original = memory.recall.bind(memory);
    const seen: Array<number | undefined> = [];
    memory.recall = ((query: Parameters<typeof memory.recall>[0]) => {
        seen.push(query.k);
        return original(query as never);
    }) as typeof memory.recall;

    await recall({ query: 'deploy', mode: 'strict', token_budget: 256, k: 3 });
    await recall({ query: 'deploy', mode: 'strict', token_budget: 256, k: 50, verbose: true });
    await recall({ query: 'deploy', mode: 'strict', token_budget: 256, verbose: true });

    assert.deepEqual(seen, [3, 50, undefined]);
    await runtime.close();
});

test('recall with space all caps merged items by k and keeps full records and per-space traces under verbose', async () => {
    const f = fixture();
    const { ingest, recall } = recall_runtime(f.runtime());
    await ingest({ project_id: 'release', text: 'Deploy checklist alpha: verify release artifact in personal space.', source: 'test', space: 'personal' });
    await ingest({ project_id: 'release', text: 'Deploy checklist beta: verify release artifact in team core space.', source: 'test', space: 'team:core' });

    const capped = parse(await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'strict', space: 'all', token_budget: 512, k: 1 }));
    assert.equal(capped.items.length, 1);
    assert.equal(capped.item_count, 1);
    assert.equal(capped.traces, undefined);

    const verbose_text = (await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'strict', space: 'all', token_budget: 512, verbose: true })).content[0].text;
    const verbose = JSON.parse(verbose_text);
    assert.equal(verbose.items.length, 2);
    assert.ok(verbose.items.every((item: any) => typeof item.node?.content?.raw === 'string'));
    assert.ok(!verbose_text.includes('"vectors":'));
    assert.equal(verbose.traces.length, 3);
    assert.ok(verbose.traces.some((entry: any) => entry.space === 'personal' && entry.trace));
    assert.ok(verbose.traces.some((entry: any) => entry.space === 'team:core' && entry.trace));
    await f.close();
});

test('historical recall with verbose returns the complete timeline and preserves items and context across single and all spaces', async () => {
    const f = fixture();
    const { ingest, recall } = recall_runtime(f.runtime());
    for (let index = 0; index < 4; index += 1) {
        await ingest({ project_id: 'release', text: `Deploy checklist step ${index}: verify release artifact ${index}.`, source: 'test', space: 'personal' });
        await ingest({ project_id: 'release', text: `Team deploy checklist step ${index}: verify release artifact ${index}.`, source: 'test', space: 'team:core' });
    }

    const single_compact = parse(await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'historical', space: 'personal', token_budget: 64, k: 1 }));
    assert.ok(single_compact.timeline.entries.length <= 1);

    const single_verbose_text = (await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'historical', space: 'personal', token_budget: 64, k: 1, verbose: true })).content[0].text;
    const single_verbose = JSON.parse(single_verbose_text);
    assert.equal(single_verbose.timeline.entries.length, 4);
    assert.equal(single_verbose.items.length, 4);
    assert.equal(typeof single_verbose.context?.text, 'string');
    assert.equal(single_verbose.trace.omitted_entries, 0);
    assert.ok(!single_verbose_text.includes('"vectors":'));

    const all_compact = parse(await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'historical', space: 'all', token_budget: 64, k: 1 }));
    assert.ok(all_compact.timeline.entries.length <= 1);
    assert.ok(all_compact.items.length <= 1);

    const all_verbose_text = (await recall({ project_id: 'release', query: 'deploy checklist release artifact', mode: 'historical', space: 'all', token_budget: 64, k: 1, verbose: true })).content[0].text;
    const all_verbose = JSON.parse(all_verbose_text);
    assert.equal(all_verbose.timeline.entries.length, 8);
    assert.equal(all_verbose.items.length, 8);
    assert.equal(typeof all_verbose.context?.text, 'string');
    assert.equal(all_verbose.traces.length, 3);
    assert.ok(!all_verbose_text.includes('"vectors":'));
    await f.close();
});
