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
 *  file  : src/core/embeddings/stack.ts
 *  usage : implements the LongMemory stack component
 */


import type { configured_embedding_provider, embedding_context, embedding_provider_config, embedding_provider_dependencies } from './types.js';
import { create_named_embedding_provider, synthetic_embedding_provider } from './providers.js';
import { normalize_embedding_vector } from './utility.js';
import { createHash } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export class fallback_embedding_provider implements configured_embedding_provider {
    readonly name: string;
    readonly dimension: number;
    constructor(private readonly providers: configured_embedding_provider[], private readonly logger: (message: string) => void = () => {}, private readonly identities: string[] = providers.map((provider) => provider.name)) {
        if (!providers.length) throw new Error('embedding fallback stack requires at least one provider');
        this.name = providers.map((provider) => provider.name).join(' -> ');
        this.dimension = providers[0].dimension;
    }
    private cache_key(index: number, text: string, context?: embedding_context): string {
        return digest(JSON.stringify([this.identities[index], this.dimension, context?.purpose ?? 'document', context?.language ?? '', digest(text)]));
    }
    async embed(text: string, context?: embedding_context): Promise<number[]> {
        const failures: string[] = [];
        for (const [index, provider] of this.providers.entries()) {
            try {
                const normalized = text.normalize('NFC');
                const key = this.cache_key(index, normalized, context);
                const cached = context?.cache?.get(key);
                if (cached) { if (index > 0) context?.on_fallback?.(); return cached; }
                const vector = normalize_embedding_vector(await provider.embed(normalized, context), this.dimension);
                try { context?.cache?.set(key, vector); } catch { /* Cache failures must not fail embedding. */ }
                if (failures.length) { context?.on_fallback?.(); this.logger(`embedding fallback selected ${provider.name} after ${failures.join('; ')}`); }
                return vector;
            } catch (error) {
                failures.push(`${provider.name}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        throw new Error(`all embedding providers failed: ${failures.join('; ')}`);
    }
    async embed_many(texts: string[], context?: embedding_context): Promise<number[][]> {
        const failures: string[] = [];
        for (const [index, provider] of this.providers.entries()) {
            try {
                const normalized = texts.map((text) => text.normalize('NFC'));
                const keys = normalized.map((text) => this.cache_key(index, text, context));
                const values = new Map<string, number[]>();
                const missing = new Map<string, string>();
                keys.forEach((key, row) => {
                    const cached = context?.cache?.get(key);
                    if (cached) values.set(key, cached);
                    else missing.set(key, normalized[row]);
                });
                const pending = [...missing.entries()];
                const fetched = pending.length === 0 ? [] : provider.embed_many
                    ? await provider.embed_many(pending.map(([, text]) => text), context)
                    : await Promise.all(pending.map(([, text]) => provider.embed(text, context)));
                if (fetched.length !== pending.length) throw new Error('embedding provider returned the wrong number of vectors');
                pending.forEach(([key], row) => {
                    const vector = normalize_embedding_vector(fetched[row], this.dimension);
                    values.set(key, vector);
                    try { context?.cache?.set(key, vector); } catch { /* Cache is optional. */ }
                });
                if (failures.length) { context?.on_fallback?.(); this.logger(`embedding fallback selected ${provider.name} after ${failures.join('; ')}`); }
                return keys.map((key) => [...values.get(key)!]);
            } catch (error) {
                failures.push(`${provider.name}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        throw new Error(`all embedding providers failed: ${failures.join('; ')}`);
    }
}

export class smart_embedding_provider implements configured_embedding_provider {
    readonly name: string;
    readonly dimension: number;
    private readonly synthetic: synthetic_embedding_provider;
    constructor(private readonly semantic: configured_embedding_provider) {
        this.dimension = semantic.dimension;
        this.synthetic = new synthetic_embedding_provider(this.dimension);
        this.name = `smart(${semantic.name})`;
    }
    async embed(text: string, context?: embedding_context): Promise<number[]> {
        const [synthetic, semantic] = await Promise.all([this.synthetic.embed(text, context), this.semantic.embed(text, context)]);
        return normalize_embedding_vector(synthetic.map((value, index) => value * 0.35 + semantic[index] * 0.65), this.dimension);
    }
    async embed_many(texts: string[], context?: embedding_context): Promise<number[][]> {
        const [synthetic, semantic] = await Promise.all([
            this.synthetic.embed_many(texts, context),
            this.semantic.embed_many ? this.semantic.embed_many(texts, context) : Promise.all(texts.map((text) => this.semantic.embed(text, context))),
        ]);
        return semantic.map((vector, row) => normalize_embedding_vector(vector.map((value, index) => synthetic[row][index] * 0.35 + value * 0.65), this.dimension));
    }
}

export function create_embedding_stack(config: embedding_provider_config, dependencies: embedding_provider_dependencies = {}): configured_embedding_provider {
    const logger = dependencies.logger ?? (() => {});
    if (config.tier === 'fast' || config.tier === 'hybrid') return new synthetic_embedding_provider(config.dimension);
    const names = [...new Set([config.provider, ...config.fallback])];
    const identities = names.map((name) => JSON.stringify([name, config[`${name}_model` as keyof embedding_provider_config] ?? null, config[`${name}_base_url` as keyof embedding_provider_config] ?? (name === 'ollama' ? config.ollama_url : name === 'local' ? config.local_url : name === 'aws' ? config.aws_region : null)]));
    const semantic = new fallback_embedding_provider(names.map((name) => create_named_embedding_provider(name, config, dependencies)), logger, identities);
    return config.tier === 'smart' ? new smart_embedding_provider(semantic) : semantic;
}
