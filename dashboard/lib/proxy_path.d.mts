export function safe_request_segments(parts: string[]): string[] | null
export function safe_proxy_segments(parts: string[]): string[] | null
export function proxy_target_allowed(url: URL): boolean
export function compatibility_allowed(method: string, path: string): boolean
export function authorization_bearer(value: string | null | undefined): string | null
export function safe_dashboard_metadata(value: unknown): Record<string, unknown>
export function dashboard_ingest_body(input: Record<string, any>, projectId?: string | null): Record<string, unknown>
