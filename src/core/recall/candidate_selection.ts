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
 *  file  : src/core/recall/candidate_selection.ts
 *  usage : implements the LongMemory candidate selection component
 */


import type { HydroNode } from '../types/hydro_node.js';
import { can_access_node } from './mode_gates.js';
import type { GateContext } from '../types/recall_mode.js';

export interface RecallIndex {

    active_nodes(world_ids: string[] | null): HydroNode[];
    iterate_active_nodes?(world_ids: string[] | null): IterableIterator<HydroNode>;
    historical_nodes?(world_ids: string[] | null): HydroNode[];

    readonly cold_scans: number;
}

export type recall_index_checkpoint = {
    readonly nodes: Map<string, HydroNode | undefined>;
};

export class InMemoryRecallIndex implements RecallIndex {
    private _cold_scans = 0;
    private readonly hot_by_id = new Map<string, HydroNode>();
    private readonly hot_by_world = new Map<string, Map<string, HydroNode>>();
    private readonly archived = new Map<string, HydroNode>();
    private readonly archived_groups = new Map<string, { node: HydroNode; count: number }>();
    private archived_superseded_session_turns = 0;
    private readonly checkpoints = new Set<recall_index_checkpoint>();

    constructor(
        hot: HydroNode[],
        private readonly cold: HydroNode[] = [],
    ) {
        for (const node of hot) this.set_node(node);
    }

    active_nodes(world_ids: string[] | null): HydroNode[] {
        if (world_ids === null) return [...this.hot_by_id.values()];
        if (world_ids.length === 1) return [...(this.hot_by_world.get(world_ids[0])?.values() ?? [])];
        const set = new Set(world_ids);
        return [...this.hot_by_id.values()].filter((node) => set.has(node.world.world_id));
    }

    iterate_active_nodes(world_ids: string[] | null): IterableIterator<HydroNode> {
        if (world_ids === null) return this.hot_by_id.values();
        if (world_ids.length === 1) {
            return (this.hot_by_world.get(world_ids[0]) ?? new Map<string, HydroNode>()).values();
        }
        const set = new Set(world_ids);
        const values = this.hot_by_id.values();
        return (function* () {
            for (const node of values) if (set.has(node.world.world_id)) yield node;
        })();
    }

    historical_nodes(world_ids: string[] | null): HydroNode[] {
        this._cold_scans++;
        const worlds = world_ids === null ? null : new Set(world_ids);
        return [...this.active_nodes(world_ids), ...[...this.archived.values()].filter((node) => worlds === null || worlds.has(node.world.world_id))];
    }

    count_readable_archived(world_ids: string[] | null, context: GateContext): number {
        const worlds = world_ids === null ? null : new Set(world_ids);
        let count = 0;
        for (const group of this.archived_groups.values()) {
            if ((worlds === null || worlds.has(group.node.world.world_id)) && can_access_node(group.node, context).allowed) count += group.count;
        }
        return count;
    }

    get cold_scans(): number {
        return this._cold_scans;
    }

    get archived_session_turns(): number {
        return this.archived_superseded_session_turns;
    }

    add(node: HydroNode): void {
        this.set_node(node);
    }

    snapshot(): HydroNode[] {
        return [...this.hot_by_id.values(), ...this.archived.values()];
    }

    checkpoint(): recall_index_checkpoint {
        const checkpoint = { nodes: new Map<string, HydroNode | undefined>() };
        this.checkpoints.add(checkpoint);
        return checkpoint;
    }

    commit(checkpoint: recall_index_checkpoint): void {
        if (!this.checkpoints.delete(checkpoint)) throw new Error('InMemoryRecallIndex: unknown checkpoint');
    }

    rollback(checkpoint: recall_index_checkpoint): void {
        if (!this.checkpoints.delete(checkpoint)) throw new Error('InMemoryRecallIndex: unknown checkpoint');
        for (const [id, node] of checkpoint.nodes) {
            this.delete_node(id);
            if (node) this.set_node(node);
        }
    }

    restore(snapshot: readonly HydroNode[]): void {
        this.hot_by_id.clear();
        this.hot_by_world.clear();
        this.archived.clear();
        this.archived_groups.clear();
        this.archived_superseded_session_turns = 0;
        for (const node of snapshot) this.set_node(node);
    }


    scan_cold(): HydroNode[] {
        this._cold_scans++;
        return [...this.cold];
    }

    private set_node(node: HydroNode): void {
        const prior = this.hot_by_id.get(node.id) ?? this.archived.get(node.id);
        for (const checkpoint of this.checkpoints) {
            if (!checkpoint.nodes.has(node.id)) checkpoint.nodes.set(node.id, prior);
        }
        this.delete_node(node.id);
        if (node.metadata.project_event_kind === 'session_turn' && (node.state.status === 'superseded' || node.temporal.superseded_at !== null)) {
            const key = this.archive_key(node);
            const group = this.archived_groups.get(key);
            if (group) group.count++;
            else this.archived_groups.set(key, { node, count: 1 });
            if (node.state.status === 'superseded') this.archived_superseded_session_turns++;
            this.archived.set(node.id, node);
            return;
        }
        if (prior && prior.world.world_id !== node.world.world_id) {
            const prior_world = this.hot_by_world.get(prior.world.world_id);
            prior_world?.delete(node.id);
            if (prior_world?.size === 0) this.hot_by_world.delete(prior.world.world_id);
        }
        this.hot_by_id.set(node.id, node);
        let world = this.hot_by_world.get(node.world.world_id);
        if (!world) {
            world = new Map<string, HydroNode>();
            this.hot_by_world.set(node.world.world_id, world);
        }
        world.set(node.id, node);
    }

    private delete_node(id: string): void {
        const archived = this.archived.get(id);
        if (archived) {
            this.archived.delete(id);
            if (archived.state.status === 'superseded') this.archived_superseded_session_turns--;
            const key = this.archive_key(archived);
            const group = this.archived_groups.get(key)!;
            if (--group.count === 0) this.archived_groups.delete(key);
        }
        const prior = this.hot_by_id.get(id);
        if (!prior) return;
        this.hot_by_id.delete(id);
        const world = this.hot_by_world.get(prior.world.world_id);
        world?.delete(id);
        if (world?.size === 0) this.hot_by_world.delete(prior.world.world_id);
    }

    private archive_key(node: HydroNode): string {
        return JSON.stringify([node.world.world_id, node.contract.source_permission]);
    }
}
