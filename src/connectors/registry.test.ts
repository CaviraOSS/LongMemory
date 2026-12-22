import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectorRegistry } from '../core/connectors/connector_registry.js';
import { create_connector_registry, default_connector_registry, reset_connector_registry } from './registry.js';

test('unregister removes a single connector and allows registering it again', () => {
    const registry = new ConnectorRegistry().register('probe', () => ({ id: 'probe' }) as never);
    assert.equal(registry.unregister('missing'), false);
    assert.equal(registry.unregister('probe'), true);
    assert.equal(registry.has('probe'), false);
    assert.equal(registry.unregister('probe'), false);
    registry.register('probe', () => ({ id: 'probe' }) as never);
    assert.equal(registry.load('probe').id, 'probe');
});

test('reset clears registrations while keeping the registry policy', () => {
    const registry = new ConnectorRegistry({ allow_env_credentials: false, allowed_connector_ids: ['allowed'] })
        .register('allowed', () => ({ id: 'allowed', config: {} }) as never)
        .register('other', () => ({ id: 'other', config: {} }) as never);
    assert.deepEqual(registry.list(), ['allowed', 'other']);
    assert.equal(registry.reset(), registry);
    assert.deepEqual(registry.list(), []);
    registry.register('allowed', (config) => ({ id: 'allowed', config }) as never);
    registry.register('other', (config) => ({ id: 'other', config }) as never);
    assert.equal((registry.load('allowed') as unknown as { config: { allow_env_credentials?: boolean } }).config.allow_env_credentials, false);
    assert.throws(() => registry.load('other'), /connector not allowed/);
});

test('scope copies factories and policy without sharing later mutations', () => {
    const seen: Array<Record<string, unknown>> = [];
    const parent = create_connector_registry({ allow_env_credentials: false, allowed_connector_ids: ['docs', 'probe'] });
    const scoped = parent.scope();
    scoped.register('probe', (config) => {
        seen.push(config ?? {});
        return scoped.load('docs');
    });

    assert.equal(parent.has('probe'), false, 'registering in a scope must not mutate its parent');
    assert.equal(scoped.has('docs'), true);
    assert.equal(scoped.load('probe').id, 'docs');
    assert.equal(seen[0]?.allow_env_credentials, false);
    assert.throws(() => scoped.load('github'), /connector not allowed/);

    assert.equal(scoped.unregister('docs'), true);
    assert.equal(parent.has('docs'), true, 'unregistering in a scope must not mutate its parent');

    const override = parent.scope({ allow_env_credentials: true, allowed_connector_ids: ['probe'] });
    override.register('probe', (config) => ({ id: 'probe', config }) as never);
    assert.equal((override.load('probe') as unknown as { config: { allow_env_credentials?: boolean } }).config.allow_env_credentials, true);
    assert.throws(() => override.load('docs'), /connector not allowed/);
});

test('scoped registries derived from the default registry do not leak test connectors', () => {
    const scoped = default_connector_registry.scope();
    scoped.register('test_registry_scope', () => scoped.load('docs'));
    assert.equal(default_connector_registry.has('test_registry_scope'), false);
    assert.equal(scoped.load('test_registry_scope').id, 'docs');
    assert.equal(scoped.unregister('test_registry_scope'), true);
});

test('reset_connector_registry restores built-ins and drops test connectors in place', () => {
    const registry = create_connector_registry({ allow_env_credentials: false, allowed_connector_ids: ['docs', 'test_temp'] });
    registry.register('test_temp', () => registry.load('docs'));
    assert.equal(registry.has('test_temp'), true);
    assert.equal(reset_connector_registry(registry), registry);
    assert.equal(registry.has('test_temp'), false);
    assert.equal(registry.has('docs'), true);
    assert.equal(registry.has('github'), true);
    assert.equal(registry.load('docs').id, 'docs');
    assert.throws(() => registry.load('github'), /connector not allowed/);
});
