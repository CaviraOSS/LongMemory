// The dashboard proxy forwards with the server API key attached, so its path allowlist has to run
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

export function safe_proxy_segments(parts) {
    if (!Array.isArray(parts) || parts.length === 0) return null
    const segments = []
    for (const part of parts) {
        const decoded = decode_segment(part)
        if (decoded === null) return null
        segments.push(decoded)
    }
    const path = segments.join('/')
    if (!(path === 'health' || path === 'v1' || path.startsWith('v1/'))) return null
    return segments
}

export function proxy_target_allowed(url) {
    const path = url.pathname
    if (!(path === '/health' || path === '/v1' || path.startsWith('/v1/'))) return false
    return !path.split('/').some((segment) => segment === '.' || segment === '..')
}
