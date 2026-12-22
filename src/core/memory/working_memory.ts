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
 *  file  : src/core/memory/working_memory.ts
 *  usage : implements the LongMemory working memory component
 */


import type { MemoryEvent } from '../engine/perception_parser.js';

export type WorkingMemoryEntry = {
    sequence: number;
    received_at: number;
    event: MemoryEvent;
};

export type WorkingMemorySnapshot = {
    sequence: number;
    entries: WorkingMemoryEntry[];
};

export type working_memory_checkpoint = {
    sequence: number;
    entries: readonly WorkingMemoryEntry[];
};

export class WorkingMemory {
    private entries: WorkingMemoryEntry[] = [];
    private sequence = 0;
    private readonly checkpoints = new Set<working_memory_checkpoint>();

    constructor(readonly capacity = 128) {
        if (!Number.isInteger(capacity) || capacity <= 0) throw new Error('working memory capacity must be positive');
    }

    push(event: MemoryEvent, received_at = Date.now()): WorkingMemoryEntry {
        const entry = { sequence: ++this.sequence, received_at: received_at, event: structuredClone(event) };
        this.entries.push(entry);
        if (this.entries.length > this.capacity) this.entries.shift();
        return entry;
    }

    recent(limit = this.capacity): WorkingMemoryEntry[] {
        return this.entries.slice(-Math.max(0, limit)).map((entry) => structuredClone(entry));
    }

    get size(): number {
        return this.entries.length;
    }

    snapshot(): WorkingMemorySnapshot {
        return { sequence: this.sequence, entries: structuredClone(this.entries) };
    }

    checkpoint(): working_memory_checkpoint {
        const checkpoint = { sequence: this.sequence, entries: this.entries.slice() };
        this.checkpoints.add(checkpoint);
        return checkpoint;
    }

    commit(checkpoint: working_memory_checkpoint): void {
        if (!this.checkpoints.delete(checkpoint)) throw new Error('WorkingMemory: unknown checkpoint');
    }

    rollback(checkpoint: working_memory_checkpoint): void {
        if (!this.checkpoints.delete(checkpoint)) throw new Error('WorkingMemory: unknown checkpoint');
        this.sequence = checkpoint.sequence;
        this.entries = checkpoint.entries.slice();
    }

    restore(snapshot: WorkingMemorySnapshot): void {
        this.sequence = snapshot.sequence;
        this.entries = structuredClone(snapshot.entries);
    }
}