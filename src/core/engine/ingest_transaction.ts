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
 *  file  : src/core/engine/ingest_transaction.ts
 *  usage : implements the LongMemory ingest transaction component
 */


import type { WorldDBAdapter } from '../grounding/worlddb_adapter.js';
import { MemorySketches } from '../math/sketches.js';
import { DurableGraph } from '../memory/durable_graph.js';
import { WorkingMemory } from '../memory/working_memory.js';
import { InMemoryRecallIndex } from '../recall/candidate_selection.js';
import { EntityResolver } from '../resolver/entity_resolver.js';
import { WorldGraph } from '../worlds/recursive_world.js';

export type IngestTransactionStores = {
    graph: DurableGraph;
    resolver: EntityResolver;
    worlds: WorldGraph;
    worlddb: WorldDBAdapter;
    index: InMemoryRecallIndex;
    sketches: MemorySketches;
    working: WorkingMemory;
};

export class IngestTransactionError extends Error {
    readonly rolled_back = true;

    constructor(readonly cause: unknown) {
        super(`ingest transaction rolled back: ${cause instanceof Error ? cause.message : String(cause)}`);
        this.name = 'IngestTransactionError';
    }
}

// Checkpoints every store before `operation` and rolls back what it changed if it throws.
// Transactions nest: an inner commit keeps its changes revertible by the enclosing transaction.
export class IngestTransaction {
    constructor(private readonly stores: IngestTransactionStores) { }

    run<T>(operation: () => T): T {
        const checkpoints = {
            graph: this.stores.graph.checkpoint(),
            worlds: this.stores.worlds.checkpoint(),
            index: this.stores.index.checkpoint(),
            resolver: this.stores.resolver.checkpoint(),
            worlddb: this.stores.worlddb.checkpoint?.(),
            sketches: this.stores.sketches.checkpoint(),
            working: this.stores.working.checkpoint(),
        };
        try {
            const result = operation();
            this.stores.graph.commit(checkpoints.graph);
            this.stores.worlds.commit(checkpoints.worlds);
            this.stores.index.commit(checkpoints.index);
            this.stores.resolver.commit(checkpoints.resolver);
            if (checkpoints.worlddb !== undefined) this.stores.worlddb.commit?.(checkpoints.worlddb);
            this.stores.sketches.commit(checkpoints.sketches);
            this.stores.working.commit(checkpoints.working);
            return result;
        } catch (error) {
            this.stores.graph.rollback(checkpoints.graph);
            this.stores.worlds.rollback(checkpoints.worlds);
            this.stores.index.rollback(checkpoints.index);
            this.stores.resolver.rollback(checkpoints.resolver);
            if (checkpoints.worlddb !== undefined) this.stores.worlddb.rollback?.(checkpoints.worlddb);
            this.stores.sketches.rollback(checkpoints.sketches);
            this.stores.working.rollback(checkpoints.working);
            throw new IngestTransactionError(error);
        }
    }
}