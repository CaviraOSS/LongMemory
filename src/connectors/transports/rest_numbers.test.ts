import test from 'node:test';
import assert from 'node:assert/strict';
import { rest_transport } from './rest.js';

const resolve_hostname = async () => [{ address: '140.82.112.5', family: 4 }];

const transport = (payload: unknown) => new rest_transport({
    id: 'notes',
    display_name: 'Notes',
    list_url: 'https://api.example.test/notes',
    response_path: 'data',
    total_path: 'meta.total',
    fields: { size: 'bytes' },
    requests_per_second: 1_000,
    fetch: async () => Response.json(payload),
    outbound: { resolve_hostname },
});

test('a total of 0 and a size of 0 are kept, not reported as unknown', async () => {
    const page = await transport({ data: [{ id: 'empty', bytes: 0 }], meta: { total: 0 } }).list({});
    assert.equal(page.total, 0);
    assert.equal(page.items[0].size, 0);
});

test('a missing or unreadable total and size are still unknown', async () => {
    const page = await transport({ data: [{ id: 'a' }, { id: 'b', bytes: 'n/a' }, { id: 'c', bytes: null }], meta: {} }).list({});
    assert.equal(page.total, null);
    assert.deepEqual(page.items.map((item) => item.size), [null, null, null]);
});

test('a boolean, array or object total and size are unknown, not 0', async () => {
    const page = await transport({ data: [{ id: 'a', bytes: false }, { id: 'b', bytes: [] }, { id: 'c', bytes: {} }], meta: { total: false } }).list({});
    assert.equal(page.total, null);
    assert.deepEqual(page.items.map((item) => item.size), [null, null, null]);
});

test('positive totals and sizes are read as numbers', async () => {
    const page = await transport({ data: [{ id: 'a', bytes: '2048' }], meta: { total: 42 } }).list({});
    assert.equal(page.total, 42);
    assert.equal(page.items[0].size, 2048);
});
