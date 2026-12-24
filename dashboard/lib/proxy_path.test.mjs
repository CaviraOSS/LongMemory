import test from 'node:test'
import assert from 'node:assert/strict'
import {
    safe_proxy_segments, proxy_target_allowed, safe_request_segments, compatibility_allowed,
    authorization_bearer, safe_dashboard_metadata, dashboard_ingest_body,
} from './proxy_path.mjs'

// Inline normalized_path_safe mirroring route.ts for testing.
const normalized_path_safe = (pathname) => {
    const stripped = pathname.replace(/^\/+/, '')
    if (!stripped) return true
    if (/[\u005c\u0000-\u001f]/.test(stripped)) return false
    if (stripped.split('/').some((segment) => segment === '.' || segment === '..')) return false
    return true
}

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

test('normalized_path_safe rejects traversal after WHATWG URL normalization', () => {
    // Paths that proxy_target_allowed permits — these are checked *first*,
    // then normalized_path_safe acts as defense-in-depth against
    // WHATWG URL normalization stripping . / .. segments.
    assert.equal(normalized_path_safe('/v1/recall'), true)
    assert.equal(normalized_path_safe('/health'), true)
    assert.equal(normalized_path_safe('/'), true)
    // Post-normalization traversal — e.g. backend resolves '../' segments away.
    assert.equal(normalized_path_safe('/v1/../admin'), false)
    assert.equal(normalized_path_safe('/health/..'), false)
    assert.equal(normalized_path_safe('/../etc/passwd'), false)
    // Null-byte injection in normalized pathname
    assert.equal(normalized_path_safe('/v1/recall\0inject'), false)
})

test('compatibility paths still reject traversal segments before any rewrite', () => {
    assert.deepEqual(safe_request_segments(['dashboard', 'stats']), ['dashboard', 'stats'])
    for (const parts of [
        ['dashboard', '..', 'stats'],
        ['memory', '%2e%2e', 'add'],
        ['memory', 'a%2fb'],
        ['dashboard', ''],
    ]) {
        assert.equal(safe_request_segments(parts), null, `${JSON.stringify(parts)} must be refused`)
    }
})

test('compatibility routes need an explicit method and path allowlist', () => {
    assert.equal(compatibility_allowed('GET', 'dashboard/stats'), true)
    assert.equal(compatibility_allowed('POST', 'memory/query'), true)
    assert.equal(compatibility_allowed('GET', 'memory/abc'), true)
    assert.equal(compatibility_allowed('PATCH', 'memory/abc'), true)
    assert.equal(compatibility_allowed('GET', 'dashboard/unknown'), false)
    assert.equal(compatibility_allowed('PUT', 'dashboard/stats'), false)
    assert.equal(compatibility_allowed('GET', 'memory/query'), false)
    assert.equal(compatibility_allowed('GET', 'v1/recall'), false)
    assert.equal(compatibility_allowed('POST', 'mcp'), false)
})

test('the proxy requires a caller bearer token and never accepts ambiguous auth', () => {
    assert.equal(authorization_bearer('Bearer alice-token_123'), 'alice-token_123')
    assert.equal(authorization_bearer('bearer abc.def-ghi='), 'abc.def-ghi=')
    for (const value of [null, undefined, '', 'abc', 'Basic abc', 'Bearer', 'Bearer a b', 'Bearer tok\nnext']) {
        assert.equal(authorization_bearer(value), null, `${JSON.stringify(value)} must be refused`)
    }
})

test('dashboard memory add uses top-level project_id and strips reserved metadata', () => {
    const body = dashboard_ingest_body({
        content: 'remember this',
        project_id: 'release',
        tags: ['one'],
        metadata: {
            project_id: 'forged',
            user_id: 'mallory',
            event_kind: 'asset',
            asset_id: 'asset:1',
            source_type: 'other',
            primary_sector: 'semantic',
            safe_key: 'ok',
        },
    }, 'fallback')
    assert.equal(body.text, 'remember this')
    assert.equal(body.project_id, 'release')
    assert.equal(body.facet_hint, 'semantic')
    assert.deepEqual(body.metadata, { source_type: 'dashboard', safe_key: 'ok' })
    assert.equal('user_id' in body, false)
    const system = dashboard_ingest_body({ content: 'x', project_id: 'system_global' }, 'release')
    assert.equal('project_id' in system, false)
    assert.equal(dashboard_ingest_body({ content: 'x' }, 'release').project_id, 'release')
    assert.deepEqual(safe_dashboard_metadata({ visibility: 'private', name: 'n' }), { name: 'n' })
})
