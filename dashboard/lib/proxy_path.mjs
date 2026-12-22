// The dashboard proxy forwards with the caller's bearer token, so its path allowlist has to run
// on the same normalized segments the URL parser will use. WHATWG URL removes `.` and `..`
// segments, which would otherwise let a request pass a `v1/` prefix check and land somewhere else.

const decode_segment = (part) => {
    if (typeof part !== 'string' || part === '') return null
    let value = part
    for (let round = 0; round < 3; round++) {
        if (value === '' || value === '.' || value === '..') return null
        if (/[/\\\u0000-\u001f]/.test(value)) return null
        let decoded
        try {
            decoded = decodeURIComponent(value)
        } catch {
            return null
        }
        if (decoded === value) return value
        value = decoded
    }
    return null
}

export function safe_request_segments(parts) {
    if (!Array.isArray(parts) || parts.length === 0) return null
    const segments = []
    for (const part of parts) {
        const decoded = decode_segment(part)
        if (decoded === null) return null
        segments.push(decoded)
    }
    return segments
}

export function safe_proxy_segments(parts) {
    const segments = safe_request_segments(parts)
    if (!segments) return null
    const path = segments.join('/')
    if (!(path === 'health' || path === 'v1' || path.startsWith('v1/'))) return null
    return segments
}

export function proxy_target_allowed(url) {
    const path = url.pathname
    if (!(path === '/health' || path === '/v1' || path.startsWith('/v1/'))) return false
    return !path.split('/').some((segment) => segment === '.' || segment === '..')
}

const compatibility_exact = new Set([
    'GET dashboard/projects',
    'GET dashboard/health',
    'GET dashboard/stats',
    'GET dashboard/activity',
    'GET dashboard/sectors/timeline',
    'GET dashboard/top-memories',
    'GET dashboard/maintenance',
    'GET memory/all',
    'GET api/temporal/timeline',
    'GET health',
    'POST memory/query',
    'POST memory/add',
    'POST memory/reinforce',
])
const compatibility_reserved_memory = new Set(['all', 'query', 'add', 'reinforce'])

// Compatibility rewrites are a separate surface from the raw proxy and require an explicit route
// plus method allowlist.
export function compatibility_allowed(method, path) {
    const name = String(method || '').toUpperCase()
    if (compatibility_exact.has(`${name} ${path}`)) return true
    const match = /^memory\/([^/]+)$/.exec(path)
    if (match && !compatibility_reserved_memory.has(match[1]) && ['GET', 'PATCH', 'DELETE'].includes(name)) return true
    return false
}

export function authorization_bearer(value) {
    if (typeof value !== 'string') return null
    const match = /^Bearer\s+(\S+)$/i.exec(value.trim())
    if (!match) return null
    const token = match[1]
    if (!/^[A-Za-z0-9._~+/=-]+$/.test(token)) return null
    return token
}

const reserved_metadata = new Set([
    'project_id', 'project_event_kind', 'user_id', 'visibility', 'owner_id', 'source_permission',
    'contract', 'event_kind', 'kind', 'resolved_entities', 'hierarchy', 'tenant_id',
    'organization_id', 'world_id', 'linked_connector_id', 'source_snapshot_ref', 'primary_sector',
    '__proto__', 'constructor', 'prototype',
])
const reserved_prefixes = ['asset_', 'skill_', 'acl', 'bindings', 'binding_', 'project_']

export function safe_dashboard_metadata(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined) continue
        if (reserved_metadata.has(key) || reserved_prefixes.some((prefix) => key.startsWith(prefix))) continue
        out[key] = entry
    }
    return out
}

export function dashboard_ingest_body(input, projectId) {
    const text = input?.content ?? input?.text
    const project = input?.project_id === 'system_global' ? undefined : (input?.project_id ?? projectId)
    const facet = input?.metadata?.primary_sector
    return {
        ...(input?.user_id ? { user_id: input.user_id } : {}),
        text,
        ...(Array.isArray(input?.tags) ? { tags: input.tags } : {}),
        ...(typeof facet === 'string' && facet ? { facet_hint: facet } : {}),
        ...(project ? { project_id: project } : {}),
        metadata: { ...safe_dashboard_metadata(input?.metadata), source_type: 'dashboard' },
    }
}
