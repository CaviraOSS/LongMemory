import assert from 'node:assert/strict';
import test from 'node:test';
import { sync_connector } from '../../core/connectors/connector_ingest.js';
import { createMemory } from '../../core/create_memory.js';
import { github_connector } from './github_connector.js';

const slug = '/repos/acme/widgets';
const issue = { number: 7, node_id: 'I_kwDOJabcd86Xyz12', title: 'Crash on start', body: 'It crashes.', state: 'open', comments: 0, html_url: 'https://github.com/acme/widgets/issues/7', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const pull = { number: 8, node_id: 'PR_kwDOJabcd86Xyz12', title: 'Fix crash', body: 'First draft.', state: 'open', html_url: 'https://github.com/acme/widgets/pull/8', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const release = { id: 9, node_id: 'RE_kwDOJabcd86Xyz12', name: 'v1', tag_name: 'v1', body: 'Notes.', assets: [], html_url: 'https://github.com/acme/widgets/releases/v1', created_at: '2026-01-01T00:00:00Z', published_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

type repository_records = { issue: typeof issue; pull: typeof pull; release: typeof release; repository: { open_issues_count: number }; comments: Array<{ id: number; body: string; updated_at: string }> };

const with_repository = async (action: (records: repository_records, sync: () => ReturnType<typeof sync_connector>, texts: () => Promise<string[]>) => Promise<void>) => {
    const records: repository_records = { issue: { ...issue }, pull: { ...pull }, release: { ...release }, repository: { open_issues_count: 1 }, comments: [] };
    const routes: Record<string, () => unknown> = {
        [slug]: () => ({ ...records.repository, id: 1, node_id: 'R_kgDOJabcd86Xyz12', full_name: 'acme/widgets', default_branch: 'main', html_url: 'https://github.com/acme/widgets' }),
        [`${slug}/git/trees/main`]: () => ({ truncated: false, tree: [] }),
        [`${slug}/issues`]: () => [records.issue],
        [`${slug}/issues/7`]: () => records.issue,
        [`${slug}/issues/7/comments`]: () => records.comments,
        [`${slug}/pulls`]: () => [records.pull],
        [`${slug}/pulls/8`]: () => records.pull,
        [`${slug}/releases`]: () => [records.release],
        [`${slug}/releases/9`]: () => records.release,
        [`${slug}/languages`]: () => ({}),
    };
    // A new connector per sync, as in a later run; the cursor lives in the memory store.
    const connector = () => new github_connector({
        owner: 'acme', repo: 'widgets', token: 'x', requests_per_second: 100_000,
        outbound: { resolve_hostname: async () => [{ address: '140.82.112.5', family: 4 }] },
        fetch: async (url) => Response.json(routes[new URL(String(url)).pathname]?.() ?? []),
    });
    const memory = createMemory({ store: 'memory' });
    let node_ids: string[] = [];
    try {
        await action(records, async () => {
            const report = await sync_connector(connector(), memory);
            node_ids = Object.values(report.cursor.items).flatMap((item) => item.node_ids);
            return report;
        }, async () => (await Promise.all(node_ids.map((id) => memory.explain(id)))).flatMap(({ node }) => node?.state.status === 'active' ? [node.content.raw] : []));
    } finally {
        await memory.close();
    }
};

test('sync picks up an edited issue, pull request and release body', async () => {
    await with_repository(async (records, sync, texts) => {
        const first = await sync();
        assert.deepEqual([first.created, first.failures], [4, []]);
        const updated_at = '2026-01-02T00:00:00Z';
        Object.assign(records.issue, { body: 'It crashes on Windows only.', updated_at });
        Object.assign(records.pull, { body: 'Final version.', updated_at });
        Object.assign(records.release, { body: 'Notes with a warning.', updated_at });
        const second = await sync();
        assert.deepEqual([second.created, second.updated, second.failures], [0, 3, []]);
        const stored = (await texts()).join('\n');
        for (const text of ['It crashes on Windows only.', 'Final version.', 'Notes with a warning.']) assert.ok(stored.includes(text), `missing: ${text}`);
        for (const text of ['It crashes.', 'First draft.', 'Notes.']) assert.ok(!stored.includes(text), `still active: ${text}`);
    });
});

test('sync stores a new issue comment and the new open issue count', async () => {
    await with_repository(async (records, sync, texts) => {
        await sync();
        const updated_at = '2026-01-02T00:00:00Z';
        records.comments.push({ id: 1, body: 'Same here.', updated_at });
        Object.assign(records.issue, { comments: 1, updated_at });
        records.repository.open_issues_count = 2;
        const second = await sync();
        assert.deepEqual([second.updated, second.unchanged, second.failures], [2, 2, []]);
        const stored = await texts();
        assert.ok(stored.includes('Same here.'));
        assert.ok(stored.some((text) => text.includes('Open issues: 2')));
        const third = await sync();
        assert.deepEqual([third.updated, third.unchanged, third.failures], [0, 4, []]);
    });
});

test('sync leaves an issue, pull request and release alone when nothing changed', async () => {
    await with_repository(async (_records, sync) => {
        await sync();
        const second = await sync();
        assert.deepEqual([second.unchanged, second.updated, second.created], [4, 0, 0]);
    });
});
