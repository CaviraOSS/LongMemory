import test from 'node:test'
import assert from 'node:assert/strict'
import { safe_proxy_segments, proxy_target_allowed } from './proxy_path.mjs'

test('the dashboard proxy accepts only /v1 and /health paths', () => {
    assert.deepEqual(safe_proxy_segments(['v1', 'recall']), ['v1', 'recall'])
    assert.deepEqual(safe_proxy_segments(['health']), ['health'])
    assert.equal(safe_proxy_segments([]), null)
    assert.equal(safe_proxy_segments(['mcp']), null)
    assert.deepEqual(safe_proxy_segments(['v1', 'recall', 'extra']), ['v1', 'recall', 'extra'])
    assert.deepEqual(safe_proxy_segments(['v1']), ['v1'])
})

test('dot segments cannot be smuggled past the allowlist', () => {
    for (const parts of [
        ['v1', '..', 'admin'],
        ['v1', '.', 'admin'],
        ['v1', '%2e%2e', 'admin'],
        ['v1', '%2E%2E', 'admin'],
        ['v1', '%252e%252e', 'admin'],
        ['v1', '..%2fadmin'],
        ['v1', 'recall%2f..%2fadmin'],
        ['v1', '', 'admin'],
        ['v1', '..\\admin'],
    ]) {
        assert.equal(safe_proxy_segments(parts), null, `${JSON.stringify(parts)} must be refused`)
    }
})

test('a normalized target path must still be under /v1 or /health', () => {
    assert.equal(proxy_target_allowed(new URL('http://127.0.0.1:7331/v1/recall')), true)
    assert.equal(proxy_target_allowed(new URL('http://127.0.0.1:7331/health')), true)
    assert.equal(proxy_target_allowed(new URL('http://127.0.0.1:7331/v1')), true)
    assert.equal(proxy_target_allowed(new URL('http://127.0.0.1:7331/admin')), false)
    assert.equal(proxy_target_allowed(new URL('http://127.0.0.1:7331/v1/../admin')), false)
    assert.equal(proxy_target_allowed(new URL('http://127.0.0.1:7331/mcp')), false)
})
