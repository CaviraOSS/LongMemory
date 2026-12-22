/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/cli/output/redact.ts
*  usage : redacts secrets from connector CLI output
*/

const sensitive_key = /token|secret|password|api[_-]?key|authorization|cookie|credential|private[_-]?key|headers?/i;

const string_rules: ReadonlyArray<[RegExp, string]> = [
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]'],
    [/\blm_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]'],
    [/\b(?:sk|pk|ghp|gho|ghu|github_pat|xox[baprs]|AKIA)[_-]?[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]'],
    [/\b(token|secret|password|api[_-]?key|access[_-]?token|private[_-]?key|authorization|cookie)(\s*[:=]\s*)((?:Bearer|Basic)\s+)?([^\s&,;]+)/gi, '$1$2$3[REDACTED]'],
];

const redact_string = (value: string): string => string_rules.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);

export function redact_secrets(value: unknown): unknown {
    if (typeof value === 'string') return redact_string(value);
    if (Array.isArray(value)) return value.map((item) => redact_secrets(item));
    if (value && typeof value === 'object') {
        const result: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            result[key] = sensitive_key.test(key) ? '[REDACTED]' : redact_secrets(item);
        }
        return result;
    }
    return value;
}

export const redact_text = (value: string): string => redact_string(value);
