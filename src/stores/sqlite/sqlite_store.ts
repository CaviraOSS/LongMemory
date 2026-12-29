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
 *  file  : src/stores/sqlite/sqlite_store.ts
 *  usage : implements the LongMemory sqlite store component
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
    execute_edge_transaction as execute_store_edge_transaction,
    type AuditAppendEntry,
    type ExportAuditPage,
    type ExportNodePage,
    type IntegrityIssue,
    type IntegrityReport,
    type KeysetNodesResult,
    type MemoryStore,
    type NodeQueryOptions,
    type PruneOptions,
    type PurgeResult,
    type StoreKind,
    type memory_maintenance_event,
} from '../../core/store.js';
import type { EdgeExecutionResult } from '../../core/edges/edge_context.js';
import { default_edge_registry, type EdgeRegistry } from '../../core/edges/edge_registry.js';
import { sketch_operations_for, type IngestResult } from '../../core/engine/ingest_engine.js';
import type { GroundedFact } from '../../core/grounding/exocortex.js';
import { MemorySketches, type MemorySketchOperation } from '../../core/math/sketches.js';
import type { Contradiction } from '../../core/types/contradiction.js';
import type { Entity } from '../../core/types/entity.js';
import type { HydroEdge } from '../../core/types/hydro_edge.js';
import type { HydroNode } from '../../core/types/hydro_node.js';
import type { World, WorldPlacement } from '../../core/types/world.js';
import type { SyncCursor } from '../../core/connectors/sync_cursor.js';
import { check_sqlite_integrity, decode_node_safely } from './integrity.js';
import { apply_migrations } from './migrations.js';
import { queries } from './queries.js';

export type SqliteStoreOptions = {
    tenant_id?: string;
    user_id?: string;
    readonly?: boolean;
    file_must_exist?: boolean;
    startup_integrity_check?: boolean;
    sketch_operation_compaction_threshold?: number;
    now?: () => number;
};

type NodeRow = { node_id: string; node_json: string; content_hash: string };

const sql_in_chunk_size = 400;
const max_runtime_issues = 128;

function normalize_alias(value: string): string {
    return value.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function sketch_kind(state: string): string {
    return String((JSON.parse(state) as { kind?: string }).kind ?? 'unknown');
}

export class SqliteStore implements MemoryStore {
    readonly kind: StoreKind = 'sqlite';
    readonly tenant_id: string;
    readonly user_id: string;
    readonly database: Database.Database;
    readonly startup_integrity_report: IntegrityReport;
    private readonly now: () => number;
    private readonly sketch_compaction_threshold: number;
    private readonly runtime_issues: IntegrityIssue[] = [];
    private readonly runtime_issue_keys = new Set<string>();
    private runtime_issue_total = 0;
    private runtime_issues_dropped = 0;
    private readonly statements = new Map<string, Database.Statement>();

    constructor(path = ':memory:', options: SqliteStoreOptions = {}) {
        this.tenant_id = options.tenant_id ?? 'default';
        this.user_id = options.user_id ?? 'default';
        this.now = options.now ?? (() => Date.now());
        this.sketch_compaction_threshold = options.sketch_operation_compaction_threshold ?? 512;
        // A write open creates the database's directory on demand, so the default
        // `.longmemory/project.db` works on a fresh machine. Read-only opens must
        // not create anything, so they keep better-sqlite3's missing-file error.
        if (path !== ':memory:' && !(options.readonly ?? false) && !(options.file_must_exist ?? false)) {
            mkdirSync(dirname(path), { recursive: true });
        }
        this.database = new Database(path, {
            readonly: options.readonly ?? false,
            fileMustExist: options.file_must_exist ?? false,
        });
        this.database.pragma('foreign_keys = ON');
        this.database.pragma('busy_timeout = 10000');
        if (!(options.readonly ?? false)) {
            if (path !== ':memory:') this.database.pragma('journal_mode = WAL');
            this.database.pragma('synchronous = NORMAL');
            apply_migrations(this.database, this.now());
        }
        this.startup_integrity_report = options.startup_integrity_check === false
            ? { ok: true, checked_nodes: 0, checked_edges: 0, checked_sketches: 0, issues: [] }
            : this.check_integrity();
    }

    transaction<T>(operation: () => T): T {
        // IMMEDIATE avoids SQLITE_BUSY_SNAPSHOT when a transaction upgrades a deferred read snapshot to a write.
        const run = this.database.transaction(operation);
        return this.database.readonly ? run() : run.immediate();
    }

    private prepare(sql: string): Database.Statement {
        const cached = this.statements.get(sql);
        if (cached) return cached;
        const statement = this.database.prepare(sql);
        this.statements.set(sql, statement);
        return statement;
    }

    private record_runtime_issue(issue: IntegrityIssue): void {
        this.runtime_issue_total++;
        const key = `${issue.table}\u0000${issue.record_id}\u0000${issue.code}`;
        if (this.runtime_issue_keys.has(key)) return;
        if (this.runtime_issues.length >= max_runtime_issues) {
            this.runtime_issues_dropped++;
            return;
        }
        this.runtime_issue_keys.add(key);
        this.runtime_issues.push(issue);
    }

    private decode_node(row: NodeRow): HydroNode | null {
        return decode_node_safely(row, row.node_id, (issue) => this.record_runtime_issue(issue));
    }

    private parse_json_record<T>(
        table: string,
        record_id: string,
        raw: string,
        matches: (value: T) => boolean,
        mismatch_message: (value: T) => string,
    ): T | null {
        try {
            const value = JSON.parse(raw) as T;
            if (!matches(value)) {
                this.record_runtime_issue({ table, record_id, code: 'id_mismatch', message: mismatch_message(value) });
                return null;
            }
            return value;
        } catch (error) {
            this.record_runtime_issue({
                table, record_id, code: 'invalid_json',
                message: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    save_node(node: HydroNode): void {
        this.transaction(() => this.save_node_internal(node));
    }

    private save_node_internal(node: HydroNode): void {
        this.prepare(`INSERT INTO hydro_nodes (
            tenant_id, user_id, node_id, content_hash, node_json,
            world_id, parent_world_id, zone, status, confidence, salience,
            valid_from, valid_to, observed_at, recorded_at, superseded_at,
            grounding_ref, grounding_score, requires_grounding, use_for_reasoning, source_required,
            has_embedding
        ) VALUES (
            @tenant_id, @user_id, @node_id, @content_hash, @node_json,
            @world_id, @parent_world_id, @zone, @status, @confidence, @salience,
            @valid_from, @valid_to, @observed_at, @recorded_at, @superseded_at,
            @grounding_ref, @grounding_score, @requires_grounding, @use_for_reasoning, @source_required,
            @has_embedding
        ) ON CONFLICT (tenant_id, user_id, node_id) DO UPDATE SET
            node_json = excluded.node_json,
            status = excluded.status,
            confidence = excluded.confidence,
            salience = excluded.salience,
            valid_to = excluded.valid_to,
            recorded_at = excluded.recorded_at,
            superseded_at = excluded.superseded_at,
            grounding_ref = excluded.grounding_ref,
            grounding_score = excluded.grounding_score,
            requires_grounding = excluded.requires_grounding,
            use_for_reasoning = excluded.use_for_reasoning,
            source_required = excluded.source_required,
            has_embedding = excluded.has_embedding`).run({
            tenant_id: this.tenant_id,
            user_id: this.user_id,
            node_id: node.id,
            content_hash: node.content_hash,
            node_json: JSON.stringify(node),
            world_id: node.world.world_id,
            parent_world_id: node.world.parent_world_id,
            zone: node.world.zone,
            status: node.state.status,
            confidence: node.state.confidence,
            salience: node.state.salience,
            valid_from: node.temporal.valid_from,
            valid_to: node.temporal.valid_to,
            observed_at: node.temporal.observed_at,
            recorded_at: node.temporal.recorded_at,
            superseded_at: node.temporal.superseded_at,
            grounding_ref: node.grounding.worlddb_ref,
            grounding_score: node.grounding.grounding_score,
            requires_grounding: Number(node.contract.requires_grounding),
            use_for_reasoning: Number(node.contract.use_for_reasoning),
            source_required: Number(node.contract.source_required),
            has_embedding: Array.isArray(node.vectors?.semantic) ? 1 : 0,
        });
    }

    load_node(node_id: string): HydroNode | null {
        const row = this.prepare(queries.load_node).get(this.tenant_id, this.user_id, node_id) as NodeRow | undefined;
        return row ? this.decode_node(row) : null;
    }

    load_nodes(): HydroNode[] {
        const rows = this.prepare(`SELECT node_id, node_json, content_hash FROM hydro_nodes
            WHERE tenant_id = ? AND user_id = ? ORDER BY recorded_at, node_id`)
            .all(this.tenant_id, this.user_id) as NodeRow[];
        return rows.flatMap((row) => {
            const node = this.decode_node(row);
            return node ? [node] : [];
        });
    }

    load_nodes_by_ids(node_ids: readonly string[]): HydroNode[] {
        const unique = [...new Set(node_ids)];
        if (unique.length === 0) return [];
        const found = new Map<string, HydroNode>();
        for (let offset = 0; offset < unique.length; offset += sql_in_chunk_size) {
            const chunk = unique.slice(offset, offset + sql_in_chunk_size);
            const placeholders = chunk.map(() => '?').join(', ');
            const rows = this.prepare(`SELECT node_id, node_json, content_hash FROM hydro_nodes
                WHERE tenant_id = ? AND user_id = ? AND node_id IN (${placeholders})`)
                .all(this.tenant_id, this.user_id, ...chunk) as NodeRow[];
            for (const row of rows) {
                const node = this.decode_node(row);
                if (node) found.set(node.id, node);
            }
        }
        return unique.flatMap((id) => {
            const node = found.get(id);
            return node ? [node] : [];
        });
    }

    load_nodes_by_id_keyset(options: {
        after_id?: string;
        limit: number;
        world_ids?: readonly string[] | null;
    }): KeysetNodesResult {
        const base = `SELECT node_id, node_json, content_hash FROM hydro_nodes
            WHERE tenant_id = ? AND user_id = ?`;
        const rows_for = (extra_sql: string, extra_params: readonly unknown[]): NodeRow[] => {
            let sql = base;
            const params: unknown[] = [this.tenant_id, this.user_id];
            if (options.after_id !== undefined) {
                sql += ' AND node_id > ?';
                params.push(options.after_id);
            }
            sql += extra_sql;
            params.push(...extra_params, options.limit + 1);
            return this.prepare(`${sql} ORDER BY node_id LIMIT ?`).all(...params) as NodeRow[];
        };
        let raw_rows: NodeRow[];
        if (options.world_ids === undefined || options.world_ids === null) {
            raw_rows = rows_for('', []);
        } else {
            const world_ids = [...new Set(options.world_ids)];
            if (world_ids.length === 0) return { nodes: [], has_more: false, next_cursor: null };
            const collected: NodeRow[] = [];
            for (let offset = 0; offset < world_ids.length; offset += sql_in_chunk_size) {
                const chunk = world_ids.slice(offset, offset + sql_in_chunk_size);
                collected.push(...rows_for(` AND world_id IN (${chunk.map(() => '?').join(', ')})`, chunk));
            }
            collected.sort((left, right) => left.node_id < right.node_id ? -1 : left.node_id > right.node_id ? 1 : 0);
            raw_rows = collected.slice(0, options.limit + 1);
        }
        const has_more = raw_rows.length > options.limit;
        const page_rows = raw_rows.slice(0, options.limit);
        const nodes = page_rows.flatMap((row) => {
            const node = this.decode_node(row);
            return node ? [node] : [];
        });
        return { nodes, has_more, next_cursor: has_more ? page_rows.at(-1)?.node_id ?? null : null };
    }

    load_edge(edge_id: string): HydroEdge | null {
        const row = this.prepare(queries.load_edge).get(this.tenant_id, this.user_id, edge_id) as { edge_json: string } | undefined;
        if (!row) return null;
        return this.parse_json_record<HydroEdge>('hydro_edges', edge_id, row.edge_json,
            (edge) => edge.id === edge_id, (edge) => `payload id ${edge.id}`);
    }

    load_edges(): HydroEdge[] {
        const rows = this.prepare(`SELECT edge_id, edge_json FROM hydro_edges
            WHERE tenant_id = ? AND user_id = ? ORDER BY recorded_at, edge_id`)
            .all(this.tenant_id, this.user_id) as Array<{ edge_id: string; edge_json: string }>;
        return rows.flatMap((row) => {
            const edge = this.parse_json_record<HydroEdge>('hydro_edges', row.edge_id, row.edge_json,
                (value) => value.id === row.edge_id, (value) => `payload id ${value.id}`);
            return edge ? [edge] : [];
        });
    }

    load_worlds(): World[] {
        const rows = this.prepare(`SELECT world_id, world_json FROM worlds
            WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at, world_id`)
            .all(this.tenant_id, this.user_id) as Array<{ world_id: string; world_json: string }>;
        const worlds = rows.flatMap((row) => {
            const world = this.parse_json_record<World>('worlds', row.world_id, row.world_json,
                (value) => value.id === row.world_id, (value) => `payload id ${value.id}`);
            return world ? [world] : [];
        });
        const normalized = this.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='world_node_refs'`).get();
        if (!normalized) return worlds;
        const by_id = new Map(worlds.map((world) => [world.id, world]));
        for (const world of worlds) {
            world.node_refs = [];
            world.edge_refs = [];
        }
        const node_refs = this.prepare(`SELECT world_id, node_id FROM world_node_refs
            WHERE tenant_id=? AND user_id=? ORDER BY world_id, node_id`)
            .all(this.tenant_id, this.user_id) as Array<{ world_id: string; node_id: string }>;
        for (const ref of node_refs) by_id.get(ref.world_id)?.node_refs.push(ref.node_id);
        const edge_refs = this.prepare(`SELECT world_id, edge_id FROM world_edge_refs
            WHERE tenant_id=? AND user_id=? ORDER BY world_id, edge_id`)
            .all(this.tenant_id, this.user_id) as Array<{ world_id: string; edge_id: string }>;
        for (const ref of edge_refs) by_id.get(ref.world_id)?.edge_refs.push(ref.edge_id);
        return worlds;
    }

    load_placements(): WorldPlacement[] {
        const table = this.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='world_placements'`).get();
        if (!table) return [];
        const rows = this.prepare(`SELECT node_id, from_world_id, to_world_id, at FROM world_placements
            WHERE tenant_id = ? AND user_id = ? ORDER BY placement_id`)
            .all(this.tenant_id, this.user_id) as Array<{
            node_id: string; from_world_id: string | null; to_world_id: string; at: number;
        }>;
        return rows.map((row) => ({
            node_id: row.node_id,
            from_world_id: row.from_world_id,
            to_world_id: row.to_world_id,
            at: row.at,
        }));
    }

    save_placements(placements: readonly WorldPlacement[]): void {
        const table = this.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='world_placements'`).get();
        if (!table) return;
        const write = () => {
            this.prepare(`DELETE FROM world_placements WHERE tenant_id = ? AND user_id = ?`)
                .run(this.tenant_id, this.user_id);
            const insert = this.prepare(`INSERT INTO world_placements
                (tenant_id, user_id, node_id, from_world_id, to_world_id, at) VALUES (?, ?, ?, ?, ?, ?)`);
            for (const placement of placements) {
                insert.run(this.tenant_id, this.user_id, placement.node_id, placement.from_world_id, placement.to_world_id, placement.at);
            }
        };
        if (this.database.inTransaction) write();
        else this.transaction(write);
    }

    load_entities(): Entity[] {
        const rows = this.prepare(`SELECT entity_id, entity_json FROM entities
            WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at, entity_id`)
            .all(this.tenant_id, this.user_id) as Array<{ entity_id: string; entity_json: string }>;
        return rows.flatMap((row) => {
            const entity = this.parse_json_record<Entity>('entities', row.entity_id, row.entity_json,
                (value) => value.id === row.entity_id, (value) => `payload id ${value.id}`);
            return entity ? [entity] : [];
        });
    }

    load_grounded_facts(): GroundedFact[] {
        const rows = this.prepare(`SELECT fact_ref, fact_json FROM grounded_facts
            WHERE tenant_id = ? AND user_id = ? ORDER BY observed_at, fact_ref`)
            .all(this.tenant_id, this.user_id) as Array<{ fact_ref: string; fact_json: string }>;
        return rows.flatMap((row) => {
            const fact = this.parse_json_record<GroundedFact>('grounded_facts', row.fact_ref, row.fact_json,
                (value) => value.ref === row.fact_ref, (value) => `payload ref ${value.ref}`);
            return fact ? [fact] : [];
        });
    }

    save_batch(nodes: readonly HydroNode[], edges: readonly HydroEdge[] = []): void {
        this.transaction(() => {
            for (const node of nodes) this.save_node_internal(node);
            for (const edge of edges) this.save_edge(edge);
        });
    }

    persist_maintenance(nodes: readonly HydroNode[], event: memory_maintenance_event): void {
        this.transaction(() => {
            for (const node of nodes) this.save_node_internal(node);
            this.append_audit({
                edge_id: null,
                edge_type: event.kind,
                at: event.at,
                affected_node_ids: event.node_ids,
                summary: `${event.kind} updated ${event.node_ids.length} node(s)`,
                audit_json: event,
            });
        });
    }

    persist_ingest(result: IngestResult): void {
        const persist = () => {
            for (const node of result.changed_nodes) this.save_node_internal(node);
            for (const edge of result.edges) this.save_edge(edge);
            this.append_audit({
                edge_id: null,
                edge_type: 'ingest',
                at: result.node.temporal.recorded_at,
                affected_node_ids: result.diff.index_updates,
                summary: `ingest committed ${result.diff.created_node_ids.length} nodes and ${result.diff.created_edge_ids.length} edges`,
                audit_json: { diff: result.diff, trace: result.trace },
            });
            this.save_sketch_operations('global', sketch_operations_for(result), result.node.temporal.recorded_at);
        };
        if (this.database.inTransaction) persist();
        else this.transaction(persist);
    }

    save_edge(edge: HydroEdge): void {
        this.prepare(`INSERT OR IGNORE INTO hydro_edges (
            tenant_id, user_id, edge_id, from_id, to_id, edge_type, confidence, weight,
            valid_from, valid_to, observed_at, recorded_at, handler, edge_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(
                this.tenant_id, this.user_id, edge.id, edge.from, edge.to, edge.type,
                edge.confidence, edge.weight, edge.temporal.valid_from, edge.temporal.valid_to,
                edge.temporal.observed_at, edge.temporal.recorded_at,
                edge.handler.handler, JSON.stringify(edge),
            );
    }

    execute_edge_transaction(
        edge: HydroEdge,
        registry: EdgeRegistry = default_edge_registry(),
    ): EdgeExecutionResult {
        return execute_store_edge_transaction(this, edge, registry);
    }

    query_current_truth(options: NodeQueryOptions): HydroNode[] {
        return this.query_nodes(queries.current_truth, options);
    }

    query_historical_truth(options: NodeQueryOptions): HydroNode[] {
        return this.query_nodes(queries.historical_truth, options);
    }

    private query_nodes(sql: string, options: NodeQueryOptions): HydroNode[] {
        const rows = this.prepare(sql).all({
            tenant_id: this.tenant_id,
            user_id: this.user_id,
            at: options.at,
            world_id: options.world_id ?? null,
            limit: options.limit ?? 100,
        }) as NodeRow[];
        return rows.flatMap((row) => {
            const node = this.decode_node(row);
            return node ? [node] : [];
        });
    }

    save_world(world: World, sync_references = true): void {
        const compact = { ...world, node_refs: [], edge_refs: [] };
        this.prepare(`INSERT INTO worlds
            (tenant_id, user_id, world_id, parent_world_id, name, zone, content_hash, world_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, user_id, world_id) DO UPDATE SET
                parent_world_id=excluded.parent_world_id, name=excluded.name, zone=excluded.zone,
                content_hash=excluded.content_hash, world_json=excluded.world_json, updated_at=excluded.updated_at`)
            .run(this.tenant_id, this.user_id, world.id, world.parent_world_id, world.name, world.zone, world.content_hash, JSON.stringify(compact), world.updated_at);
        if (!sync_references) return;
        this.prepare(`DELETE FROM world_node_refs WHERE tenant_id=? AND user_id=? AND world_id=?`)
            .run(this.tenant_id, this.user_id, world.id);
        this.prepare(`DELETE FROM world_edge_refs WHERE tenant_id=? AND user_id=? AND world_id=?`)
            .run(this.tenant_id, this.user_id, world.id);
        for (const node_id of world.node_refs) this.add_world_node_ref(world.id, node_id);
        for (const edge_id of world.edge_refs) this.add_world_edge_ref(world.id, edge_id);
    }

    add_world_node_ref(world_id: string, node_id: string): void {
        this.prepare(`INSERT OR IGNORE INTO world_node_refs (tenant_id, user_id, world_id, node_id)
            VALUES (?, ?, ?, ?)`)
            .run(this.tenant_id, this.user_id, world_id, node_id);
    }

    add_world_edge_ref(world_id: string, edge_id: string): void {
        this.prepare(`INSERT OR IGNORE INTO world_edge_refs (tenant_id, user_id, world_id, edge_id)
            VALUES (?, ?, ?, ?)`)
            .run(this.tenant_id, this.user_id, world_id, edge_id);
    }

    save_entity(entity: Entity): void {
        this.transaction(() => {
            this.prepare(`INSERT INTO entities
                (tenant_id, user_id, entity_id, canonical_name, entity_type, confidence, entity_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, user_id, entity_id) DO UPDATE SET
                    canonical_name=excluded.canonical_name, entity_type=excluded.entity_type,
                    confidence=excluded.confidence, entity_json=excluded.entity_json, updated_at=excluded.updated_at`)
                .run(this.tenant_id, this.user_id, entity.id, entity.canonical_name, entity.type, entity.confidence, JSON.stringify(entity), entity.updated_at);
            for (const alias of [entity.canonical_name, ...entity.aliases]) {
                this.prepare(`INSERT INTO entity_aliases
                    (tenant_id, user_id, normalized_alias, entity_id, alias) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (tenant_id, user_id, normalized_alias) DO UPDATE SET entity_id=excluded.entity_id, alias=excluded.alias`)
                    .run(this.tenant_id, this.user_id, normalize_alias(alias), entity.id, alias);
            }
        });
    }

    load_entity(entity_id: string): Entity | null {
        const row = this.prepare(`SELECT entity_json FROM entities
            WHERE tenant_id=? AND user_id=? AND entity_id=?`).get(this.tenant_id, this.user_id, entity_id) as { entity_json: string } | undefined;
        if (!row) return null;
        return this.parse_json_record<Entity>('entities', entity_id, row.entity_json,
            (value) => value.id === entity_id, (value) => `payload id ${value.id}`);
    }

    canonical_entity_id(alias: string): string | null {
        const row = this.prepare(queries.canonical_alias)
            .get(this.tenant_id, this.user_id, normalize_alias(alias)) as { entity_id: string } | undefined;
        return row?.entity_id ?? null;
    }

    save_grounded_fact(fact: GroundedFact): void {
        this.prepare(`INSERT INTO grounded_facts
            (tenant_id, user_id, fact_ref, statement, source_id, source_kind, source_reliability,
             observed_at, valid_from, valid_to, fact_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, user_id, fact_ref) DO UPDATE SET
                statement=excluded.statement, source_id=excluded.source_id, source_kind=excluded.source_kind,
                source_reliability=excluded.source_reliability, observed_at=excluded.observed_at,
                valid_from=excluded.valid_from, valid_to=excluded.valid_to, fact_json=excluded.fact_json`)
            .run(this.tenant_id, this.user_id, fact.ref, fact.statement, fact.source.id, fact.source.kind,
                fact.source.reliability, fact.observed_at, fact.valid_from, fact.valid_to, JSON.stringify(fact));
    }

    load_grounded_fact(ref: string): GroundedFact | null {
        const row = this.prepare(`SELECT fact_json FROM grounded_facts
            WHERE tenant_id=? AND user_id=? AND fact_ref=?`).get(this.tenant_id, this.user_id, ref) as { fact_json: string } | undefined;
        if (!row) return null;
        return this.parse_json_record<GroundedFact>('grounded_facts', ref, row.fact_json,
            (value) => value.ref === ref, (value) => `payload ref ${value.ref}`);
    }

    get_embedding_cache(key: string): number[] | null {
        const row = this.prepare('SELECT vector_json FROM embedding_cache WHERE tenant_id = ? AND user_id = ? AND cache_key = ?')
            .get(this.tenant_id, this.user_id, key) as { vector_json: string } | undefined;
        if (!row) return null;
        try {
            const vector: unknown = JSON.parse(row.vector_json);
            return Array.isArray(vector) && vector.every((value) => typeof value === 'number') ? vector as number[] : null;
        } catch {
            return null;
        }
    }

    set_embedding_cache(key: string, vector: readonly number[], capacity: number): void {
        if (capacity <= 0) return;
        this.transaction(() => {
            this.prepare('INSERT OR REPLACE INTO embedding_cache (tenant_id, user_id, cache_key, vector_json) VALUES (?, ?, ?, ?)')
                .run(this.tenant_id, this.user_id, key, JSON.stringify(vector));
            this.prepare(`DELETE FROM embedding_cache WHERE rowid IN (
                SELECT rowid FROM embedding_cache WHERE tenant_id = ? AND user_id = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?
            )`).run(this.tenant_id, this.user_id, capacity);
        });
    }

    get_space_quota(): { memories: number | null; embeddings: number | null } {
        const row = this.prepare('SELECT memories, embeddings FROM space_quotas WHERE tenant_id=? AND user_id=?')
            .get(this.tenant_id, this.user_id) as { memories: number | null; embeddings: number | null } | undefined;
        return { memories: row?.memories ?? null, embeddings: row?.embeddings ?? null };
    }

    get_space_usage(): { used_memories: number; used_embeddings: number } {
        try {
            const row = this.prepare('SELECT memories, embeddings FROM space_usage WHERE tenant_id=? AND user_id=?')
                .get(this.tenant_id, this.user_id) as { memories: number; embeddings: number } | undefined;
            return { used_memories: row?.memories ?? 0, used_embeddings: row?.embeddings ?? 0 };
        } catch (error) {
            if (!(error instanceof Error && error.message.includes('no such table'))) throw error;
            const row = this.prepare(`SELECT count(*) AS used_memories,
                count(CASE WHEN json_type(node_json, '$.vectors.semantic')='array' THEN 1 END) AS used_embeddings
                FROM hydro_nodes WHERE tenant_id=? AND user_id=?`)
                .get(this.tenant_id, this.user_id) as { used_memories: number; used_embeddings: number };
            return { used_memories: row.used_memories, used_embeddings: row.used_embeddings };
        }
    }

    set_space_quota(quota: { memories: number | null; embeddings: number | null }): void {
        this.prepare(`INSERT INTO space_quotas (tenant_id, user_id, memories, embeddings) VALUES (?, ?, ?, ?)
            ON CONFLICT (tenant_id, user_id) DO UPDATE SET memories=excluded.memories, embeddings=excluded.embeddings`)
            .run(this.tenant_id, this.user_id, quota.memories, quota.embeddings);
    }

    private no_cursor_table(error: unknown, readonly: boolean): boolean {
        return readonly && error instanceof Error && error.message.includes('no such table');
    }

    get_connector_cursor(key: string): SyncCursor | null {
        try {
            const row = this.prepare('SELECT cursor_json FROM connector_sync_cursors WHERE tenant_id = ? AND user_id = ? AND cursor_key = ?')
                .get(this.tenant_id, this.user_id, key) as { cursor_json: string } | undefined;
            return row ? JSON.parse(row.cursor_json) as SyncCursor : null;
        } catch (error) {
            if (this.no_cursor_table(error, this.database.readonly)) return null;
            throw error;
        }
    }

    set_connector_cursor(key: string, cursor: SyncCursor): void {
        this.prepare('INSERT OR REPLACE INTO connector_sync_cursors (tenant_id, user_id, cursor_key, cursor_json) VALUES (?, ?, ?, ?)')
            .run(this.tenant_id, this.user_id, key, JSON.stringify(cursor));
    }

    append_audit(entry: AuditAppendEntry): void {
        this.prepare(`INSERT INTO audit_log
            (tenant_id, user_id, edge_id, edge_type, at, affected_node_ids_json, summary, audit_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(
                this.tenant_id,
                this.user_id,
                entry.edge_id ?? null,
                entry.edge_type ?? null,
                entry.at,
                JSON.stringify(entry.affected_node_ids),
                entry.summary,
                JSON.stringify(entry.audit_json ?? entry.payload ?? {}),
            );
    }

    save_sketch_state(key: string, sketches: MemorySketches, at = this.now()): void {
        this.transaction(() => this.write_sketch_state(key, sketches, at));
    }

    private write_sketch_state(key: string, sketches: MemorySketches, at: number): void {
        const state = sketches.serialize();
        const row = this.prepare(`SELECT COALESCE(MAX(operation_id), 0) AS operation_id FROM sketch_operations
            WHERE tenant_id=? AND user_id=? AND sketch_key=?`)
            .get(this.tenant_id, this.user_id, key) as { operation_id: number };
        this.prepare(`INSERT INTO sketch_states
            (tenant_id, user_id, sketch_key, sketch_kind, state_json, updated_at, applied_operation_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, user_id, sketch_key) DO UPDATE SET
                sketch_kind=excluded.sketch_kind, state_json=excluded.state_json,
                updated_at=excluded.updated_at, applied_operation_id=excluded.applied_operation_id`)
            .run(this.tenant_id, this.user_id, key, sketch_kind(state), state, at, row.operation_id);
        this.prepare(`DELETE FROM sketch_operations
            WHERE tenant_id=? AND user_id=? AND sketch_key=? AND operation_id<=?`)
            .run(this.tenant_id, this.user_id, key, row.operation_id);
    }

    load_sketch_state(key: string): MemorySketches | null {
        const row = this.prepare(`SELECT state_json, applied_operation_id FROM sketch_states
            WHERE tenant_id=? AND user_id=? AND sketch_key=?`).get(this.tenant_id, this.user_id, key) as { state_json: string; applied_operation_id: number } | undefined;
        if (!row) return null;
        try {
            const sketches = MemorySketches.deserialize(row.state_json);
            const operations = this.prepare(`SELECT operation_json FROM sketch_operations
                WHERE tenant_id=? AND user_id=? AND sketch_key=? AND operation_id>?
                ORDER BY operation_id`)
                .all(this.tenant_id, this.user_id, key, row.applied_operation_id) as Array<{ operation_json: string }>;
            for (const operation of operations) sketches.apply_operation(JSON.parse(operation.operation_json) as MemorySketchOperation);
            return sketches;
        } catch (error) {
            this.record_runtime_issue({
                table: 'sketch_states', record_id: key, code: 'invalid_sketch',
                message: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }

    // Appends to the operation log that load_sketch_state replays over the last full snapshot.
    save_sketch_operations(key: string, operations: readonly MemorySketchOperation[], at: number): void {
        const write = () => {
            const insert = this.prepare(`INSERT INTO sketch_operations
                (tenant_id, user_id, sketch_key, operation_json, recorded_at) VALUES (?, ?, ?, ?, ?)`);
            for (const operation of operations) insert.run(this.tenant_id, this.user_id, key, JSON.stringify(operation), at);
            if (this.sketch_compaction_threshold > 0) {
                const row = this.prepare(`SELECT count(*) AS count FROM sketch_operations
                    WHERE tenant_id=? AND user_id=? AND sketch_key=?`)
                    .get(this.tenant_id, this.user_id, key) as { count: number };
                if (row.count >= this.sketch_compaction_threshold) this.compact_sketch_state_internal(key, at);
            }
        };
        if (this.database.inTransaction) write();
        else this.transaction(write);
    }

    private compact_sketch_state_internal(key: string, at: number): number {
        const count = (this.prepare(`SELECT count(*) AS count FROM sketch_operations
            WHERE tenant_id=? AND user_id=? AND sketch_key=?`)
            .get(this.tenant_id, this.user_id, key) as { count: number }).count;
        if (count === 0) return 0;
        const sketches = this.load_sketch_state(key);
        if (!sketches) return 0;
        this.write_sketch_state(key, sketches, at);
        return count;
    }

    compact_sketch_state(key: string, at = this.now()): number {
        return this.transaction(() => this.compact_sketch_state_internal(key, at));
    }

    compact_sketch_states(at = this.now()): { pruned: number; compacted: number } {
        return this.transaction(() => {
            let table: unknown;
            try {
                table = this.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='sketch_operations'`).get();
            } catch {
                return { pruned: 0, compacted: 0 };
            }
            if (!table) return { pruned: 0, compacted: 0 };
            const keys = this.prepare(`SELECT DISTINCT sketch_key FROM sketch_operations
                WHERE tenant_id=? AND user_id=?`).all(this.tenant_id, this.user_id) as Array<{ sketch_key: string }>;
            let pruned = 0;
            let compacted = 0;
            for (const { sketch_key } of keys) {
                const removed = this.compact_sketch_state_internal(sketch_key, at);
                if (removed > 0) {
                    pruned += removed;
                    compacted++;
                }
            }
            return { pruned, compacted };
        });
    }

    prune_audit_log(options: PruneOptions): number {
        return this.transaction(() => {
            let removed = 0;
            if (options.before !== undefined) {
                removed += this.prepare(`DELETE FROM audit_log
                    WHERE tenant_id=? AND user_id=? AND at < ?`)
                    .run(this.tenant_id, this.user_id, options.before).changes;
            }
            if (options.max_rows !== undefined) {
                removed += this.prepare(`DELETE FROM audit_log
                    WHERE tenant_id=? AND user_id=? AND audit_id IN (
                        SELECT audit_id FROM audit_log
                        WHERE tenant_id=? AND user_id=?
                        ORDER BY audit_id DESC LIMIT -1 OFFSET ?
                    )`)
                    .run(this.tenant_id, this.user_id, this.tenant_id, this.user_id, options.max_rows).changes;
            }
            return removed;
        });
    }

    prune_cold_logs(options: PruneOptions): number {
        return this.transaction(() => {
            let removed = 0;
            if (options.before !== undefined) {
                removed += this.prepare(`DELETE FROM cold_logs
                    WHERE tenant_id=? AND user_id=? AND recorded_at < ?`)
                    .run(this.tenant_id, this.user_id, options.before).changes;
            }
            if (options.max_rows !== undefined) {
                removed += this.prepare(`DELETE FROM cold_logs
                    WHERE tenant_id=? AND user_id=? AND log_id IN (
                        SELECT log_id FROM cold_logs
                        WHERE tenant_id=? AND user_id=?
                        ORDER BY log_id DESC LIMIT -1 OFFSET ?
                    )`)
                    .run(this.tenant_id, this.user_id, this.tenant_id, this.user_id, options.max_rows).changes;
            }
            return removed;
        });
    }

    export_nodes_page(after: number, limit: number): ExportNodePage {
        const rows = this.prepare(`SELECT rowid AS cursor, node_id, node_json, content_hash FROM hydro_nodes
            WHERE tenant_id=? AND user_id=? AND rowid>? ORDER BY rowid LIMIT ?`)
            .all(this.tenant_id, this.user_id, after, limit + 1) as Array<{ cursor: number; node_id: string; node_json: string; content_hash: string }>;
        const has_more = rows.length > limit;
        const page_rows = rows.slice(0, limit);
        const items = page_rows.flatMap((row) => {
            const node = this.decode_node(row);
            return node ? [{ cursor: row.cursor, node }] : [];
        });
        return { items, has_more, next_cursor: has_more ? page_rows.at(-1)?.cursor ?? null : null };
    }

    export_audit_page(after: number, limit: number): ExportAuditPage {
        const rows = this.prepare(`SELECT audit_id, edge_type, at, affected_node_ids_json FROM audit_log
            WHERE tenant_id=? AND user_id=? AND audit_id>? ORDER BY audit_id LIMIT ?`)
            .all(this.tenant_id, this.user_id, after, limit + 1) as Array<{
            audit_id: number; edge_type: string | null; at: number; affected_node_ids_json: string;
        }>;
        const items = rows.slice(0, limit).map((row) => {
            let ids: string[] = [];
            try {
                const parsed: unknown = JSON.parse(row.affected_node_ids_json);
                if (Array.isArray(parsed) && parsed.every((id) => typeof id === 'string')) ids = parsed as string[];
            } catch { ids = []; }
            return { audit_id: row.audit_id, edge_type: row.edge_type, at: row.at, affected_node_ids: ids };
        });
        return { items, has_more: rows.length > limit };
    }

    purge_nodes(node_ids: readonly string[]): PurgeResult {
        const unique = [...new Set(node_ids)];
        if (unique.length === 0) return { nodes: 0, edges: 0, contradictions: 0, world_node_refs: 0, world_edge_refs: 0 };
        const chunks: string[][] = [];
        for (let offset = 0; offset < unique.length; offset += sql_in_chunk_size) {
            chunks.push(unique.slice(offset, offset + sql_in_chunk_size));
        }
        const placeholders_of = (chunk: readonly string[]): string => chunk.map(() => '?').join(', ');
        return this.transaction(() => {
            const edgeIds = new Set<string>();
            for (const chunk of chunks) {
                const placeholders = placeholders_of(chunk);
                const rows = this.prepare(`SELECT edge_id FROM hydro_edges
                    WHERE tenant_id=? AND user_id=? AND (from_id IN (${placeholders}) OR to_id IN (${placeholders}))`)
                    .all(this.tenant_id, this.user_id, ...chunk, ...chunk) as Array<{ edge_id: string }>;
                for (const row of rows) edgeIds.add(row.edge_id);
            }
            let edges = 0;
            let contradictions = 0;
            let world_node_refs = 0;
            const placement_table = this.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='world_placements'`).get();
            for (const chunk of chunks) {
                const placeholders = placeholders_of(chunk);
                edges += this.prepare(`DELETE FROM hydro_edges
                    WHERE tenant_id=? AND user_id=? AND (from_id IN (${placeholders}) OR to_id IN (${placeholders}))`)
                    .run(this.tenant_id, this.user_id, ...chunk, ...chunk).changes;
                contradictions += this.prepare(`DELETE FROM contradictions
                    WHERE tenant_id=? AND user_id=? AND (node_a IN (${placeholders}) OR node_b IN (${placeholders}))`)
                    .run(this.tenant_id, this.user_id, ...chunk, ...chunk).changes;
                world_node_refs += this.prepare(`DELETE FROM world_node_refs
                    WHERE tenant_id=? AND user_id=? AND node_id IN (${placeholders})`)
                    .run(this.tenant_id, this.user_id, ...chunk).changes;
                if (placement_table) {
                    this.prepare(`DELETE FROM world_placements
                        WHERE tenant_id=? AND user_id=? AND node_id IN (${placeholders})`)
                        .run(this.tenant_id, this.user_id, ...chunk);
                }
            }
            let world_edge_refs = 0;
            const edge_id_list = [...edgeIds];
            for (let offset = 0; offset < edge_id_list.length; offset += sql_in_chunk_size) {
                const chunk = edge_id_list.slice(offset, offset + sql_in_chunk_size);
                const placeholders = placeholders_of(chunk);
                world_edge_refs += this.prepare(`DELETE FROM world_edge_refs
                    WHERE tenant_id=? AND user_id=? AND edge_id IN (${placeholders})`)
                    .run(this.tenant_id, this.user_id, ...chunk).changes;
            }
            let nodes = 0;
            for (const chunk of chunks) {
                const placeholders = placeholders_of(chunk);
                nodes += this.prepare(`DELETE FROM hydro_nodes
                    WHERE tenant_id=? AND user_id=? AND node_id IN (${placeholders})`)
                    .run(this.tenant_id, this.user_id, ...chunk).changes;
            }
            return { nodes, edges, contradictions, world_node_refs, world_edge_refs };
        });
    }

    append_cold_log(payload: unknown, event_id?: string, recorded_at = this.now()): number {
        const result = this.prepare(`INSERT INTO cold_logs
            (tenant_id, user_id, event_id, recorded_at, payload_json) VALUES (?, ?, ?, ?, ?)`)
            .run(this.tenant_id, this.user_id, event_id ?? null, recorded_at, JSON.stringify(payload));
        return Number(result.lastInsertRowid);
    }

    save_contradiction(contradiction: Contradiction): void {
        this.prepare(`INSERT INTO contradictions
            (tenant_id, user_id, contradiction_id, node_a, node_b, severity, pressure, resolved, created_at, contradiction_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, user_id, contradiction_id) DO UPDATE SET
                severity=excluded.severity, pressure=excluded.pressure, resolved=excluded.resolved,
                contradiction_json=excluded.contradiction_json`)
            .run(this.tenant_id, this.user_id, contradiction.id, contradiction.node_a, contradiction.node_b,
                contradiction.severity, contradiction.pressure, Number(contradiction.resolved), contradiction.created_at,
                JSON.stringify(contradiction));
    }

    check_integrity(): IntegrityReport {
        const report = check_sqlite_integrity(this.database, { tenant_id: this.tenant_id, user_id: this.user_id });
        if (this.runtime_issue_total === 0) return report;
        return {
            ...report,
            ok: false,
            issues: [...report.issues, ...this.runtime_issues],
            runtime_issue_summary: {
                retained: this.runtime_issues.length,
                total: this.runtime_issue_total,
                dropped: this.runtime_issues_dropped,
            },
        };
    }

    corruption_issues(): IntegrityIssue[] {
        return [...this.runtime_issues];
    }

    close(): void {
        this.database.close();
    }
}
