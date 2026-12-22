/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : src/core/connectors/connector_registry.ts
 *  usage : implements the LongMemory connector registry component
 */


import type { Connector, connector_config, connector_factory } from './connector.js';

export type connector_registry_options = {
    allow_env_credentials?: boolean;
    allowed_connector_ids?: readonly string[];
};

export class ConnectorRegistry {
    private readonly factories = new Map<string, connector_factory>();
    private readonly allow_env_credentials: boolean;
    private readonly allowed_connector_ids: ReadonlySet<string> | null;

    constructor(options: connector_registry_options = {}) {
        this.allow_env_credentials = options.allow_env_credentials !== false;
        this.allowed_connector_ids = options.allowed_connector_ids ? new Set(options.allowed_connector_ids) : null;
    }

    register(id: string, factory: connector_factory): this {
        if (this.factories.has(id)) throw new Error(`connector already registered: ${id}`);
        this.factories.set(id, factory);
        return this;
    }

    unregister(id: string): boolean {
        return this.factories.delete(id);
    }

    reset(): this {
        this.factories.clear();
        return this;
    }

    // A child registry keeps per-test registrations and policy overrides away from the shared parent.
    scope(options: connector_registry_options = {}): ConnectorRegistry {
        const scoped = new ConnectorRegistry({
            allow_env_credentials: options.allow_env_credentials ?? this.allow_env_credentials,
            allowed_connector_ids: options.allowed_connector_ids ?? (this.allowed_connector_ids ? [...this.allowed_connector_ids] : undefined),
        });
        for (const [id, factory] of this.factories) scoped.factories.set(id, factory);
        return scoped;
    }

    has(id: string): boolean {
        return this.factories.has(id);
    }

    list(): string[] {
        return [...this.factories.keys()].sort();
    }

    load(id: string, config: connector_config = {}): Connector {
        if (this.allowed_connector_ids && !this.allowed_connector_ids.has(id)) throw new Error(`connector not allowed: ${id}`);
        const factory = this.factories.get(id);
        if (!factory) throw new Error(`unknown connector: ${id}`);
        const allow_env_credentials = this.allow_env_credentials && config.allow_env_credentials !== false;
        return factory({ ...config, allow_env_credentials });
    }
}