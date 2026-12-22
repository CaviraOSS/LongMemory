import assert from 'node:assert/strict';
import test from 'node:test';
import { redact_secrets, redact_text } from './redact.js';

test('redact_secrets recursively replaces sensitive keys and secret-looking strings', () => {
    const result = redact_secrets({
        connector_id: 'docs',
        config: {
            token: 'plain-token',
            nested: {
                apiKey: 'plain-key',
                password: 'plain-password',
                headers: { Authorization: 'Bearer abc123' },
                label: 'Bearer abc123',
                url: 'https://example.com/page?token=plain-token&page=1',
            },
        },
        failures: [{ item_id: 'a', message: 'request failed with token=plain-token and lm_abcdefghijkl_secret' }],
    }) as Record<string, any>;
    assert.equal(result.config.token, '[REDACTED]');
    assert.equal(result.config.nested.apiKey, '[REDACTED]');
    assert.equal(result.config.nested.password, '[REDACTED]');
    assert.equal(result.config.nested.headers, '[REDACTED]');
    assert.equal(result.config.nested.label, 'Bearer [REDACTED]');
    assert.equal(result.config.nested.url, 'https://example.com/page?token=[REDACTED]&page=1');
    assert.equal(result.failures[0].item_id, 'a');
    assert.equal(result.failures[0].message, 'request failed with token=[REDACTED] and [REDACTED]');
    assert.equal(redact_text('authorization: Bearer xyz'), 'authorization: Bearer [REDACTED]');
});
