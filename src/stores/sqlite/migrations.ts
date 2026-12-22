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
 *  file  : src/stores/sqlite/migrations.ts
 *  usage : implements the LongMemory migrations component
 */


import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';

export type Migration = {
    version: number;
    name: string;
    sql: string;
};

export function load_schema_sql(): string {
    return readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
}

export function migrations(): Migration[] {
    return [
        { version: 1, name: 'initial_hydrograph_schema', sql: load_schema_sql() },
        {
            version: 2,
            name: 'incremental_sketch_journal',
            sql: `ALTER TABLE sketch_states ADD COLUMN applied_operation_id INTEGER NOT NULL DEFAULT 0;
                CREATE TABLE sketch_operations (
                    operation_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tenant_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    sketch_key TEXT NOT NULL,
                    operation_json TEXT NOT NULL,
                    recorded_at INTEGER NOT NULL
                );
                CREATE INDEX idx_sketch_operations_scope
                    ON sketch_operations (tenant_id, user_id, sketch_key, operation_id);`,
        },
        {
            version: 3,
            name: 'normalized_world_memberships',
            sql: `CREATE TABLE IF NOT EXISTS world_node_refs (
                    tenant_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    world_id TEXT NOT NULL,
                    node_id TEXT NOT NULL,
                    PRIMARY KEY (tenant_id, user_id, world_id, node_id)
                );
                CREATE TABLE IF NOT EXISTS world_edge_refs (
                    tenant_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    world_id TEXT NOT NULL,
                    edge_id TEXT NOT NULL,
                    PRIMARY KEY (tenant_id, user_id, world_id, edge_id)
                );
                INSERT OR IGNORE INTO world_node_refs (tenant_id, user_id, world_id, node_id)
                    SELECT worlds.tenant_id, worlds.user_id, worlds.world_id, value
                    FROM worlds, json_each(worlds.world_json, '$.node_refs');
                INSERT OR IGNORE INTO world_edge_refs (tenant_id, user_id, world_id, edge_id)
                    SELECT worlds.tenant_id, worlds.user_id, worlds.world_id, value
                    FROM worlds, json_each(worlds.world_json, '$.edge_refs');
                UPDATE worlds SET world_json = json_set(
                    world_json,
                    '$.node_refs', json('[]'),
                    '$.edge_refs', json('[]')
                );
                CREATE INDEX IF NOT EXISTS idx_world_node_refs_node
                    ON world_node_refs (tenant_id, user_id, node_id);
                CREATE INDEX IF NOT EXISTS idx_world_edge_refs_edge
                    ON world_edge_refs (tenant_id, user_id, edge_id);`,
        },
        {
            version: 4,
            name: 'embedding_cache',
            sql: `CREATE TABLE IF NOT EXISTS embedding_cache (
                tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, cache_key TEXT NOT NULL,
                vector_json TEXT NOT NULL, PRIMARY KEY (tenant_id, user_id, cache_key)
            );`,
        },
        {
            version: 5,
            name: 'connector_sync_cursors',
            sql: `CREATE TABLE IF NOT EXISTS connector_sync_cursors (
                tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, cursor_key TEXT NOT NULL,
                cursor_json TEXT NOT NULL, PRIMARY KEY (tenant_id, user_id, cursor_key)
            );`,
        },
        {
            version: 6,
            name: 'space_quotas',
            sql: `CREATE TABLE space_quotas (
                tenant_id TEXT NOT NULL, user_id TEXT NOT NULL,
                memories INTEGER CHECK (memories IS NULL OR memories >= 0),
                embeddings INTEGER CHECK (embeddings IS NULL OR embeddings >= 0),
                PRIMARY KEY (tenant_id, user_id)
            );
            CREATE TRIGGER enforce_space_quota_insert BEFORE INSERT ON hydro_nodes
            WHEN NOT EXISTS (SELECT 1 FROM hydro_nodes WHERE tenant_id=NEW.tenant_id AND user_id=NEW.user_id AND node_id=NEW.node_id)
            BEGIN
                SELECT CASE WHEN EXISTS (SELECT 1 FROM space_quotas q WHERE q.tenant_id=NEW.tenant_id AND q.user_id=NEW.user_id AND q.memories IS NOT NULL AND
                    (SELECT count(*) FROM hydro_nodes n WHERE n.tenant_id=NEW.tenant_id AND n.user_id=NEW.user_id) >= q.memories)
                    THEN RAISE(ABORT, 'memory quota exceeded') END;
                SELECT CASE WHEN json_type(NEW.node_json, '$.vectors.semantic')='array' AND EXISTS
                    (SELECT 1 FROM space_quotas q WHERE q.tenant_id=NEW.tenant_id AND q.user_id=NEW.user_id AND q.embeddings IS NOT NULL AND
                    (SELECT count(*) FROM hydro_nodes n WHERE n.tenant_id=NEW.tenant_id AND n.user_id=NEW.user_id AND json_type(n.node_json, '$.vectors.semantic')='array') >= q.embeddings)
                    THEN RAISE(ABORT, 'embedding quota exceeded') END;
            END;
            CREATE TRIGGER enforce_space_quota_update BEFORE UPDATE OF node_json ON hydro_nodes
            WHEN COALESCE(json_type(OLD.node_json, '$.vectors.semantic'),'null') <> 'array' AND json_type(NEW.node_json, '$.vectors.semantic')='array'
            BEGIN
                SELECT CASE WHEN EXISTS (SELECT 1 FROM space_quotas q WHERE q.tenant_id=NEW.tenant_id AND q.user_id=NEW.user_id AND q.embeddings IS NOT NULL AND
                    (SELECT count(*) FROM hydro_nodes n WHERE n.tenant_id=NEW.tenant_id AND n.user_id=NEW.user_id AND json_type(n.node_json, '$.vectors.semantic')='array') >= q.embeddings)
                    THEN RAISE(ABORT, 'embedding quota exceeded') END;
            END;`,
        },
        {
            version: 7,
            name: 'world_placement_history',
            sql: `CREATE TABLE IF NOT EXISTS world_placements (
                    placement_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tenant_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    node_id TEXT NOT NULL,
                    from_world_id TEXT,
                    to_world_id TEXT NOT NULL,
                    at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_world_placements_scope
                    ON world_placements (tenant_id, user_id, placement_id);
                CREATE INDEX IF NOT EXISTS idx_world_placements_node
                    ON world_placements (tenant_id, user_id, node_id);`,
        },
        {
            version: 8,
            name: 'quota_counters_and_cleanup',
            sql: `ALTER TABLE hydro_nodes ADD COLUMN has_embedding INTEGER NOT NULL DEFAULT 0;
                UPDATE hydro_nodes SET has_embedding = CASE
                    WHEN json_valid(node_json) = 1 AND json_type(node_json, '$.vectors.semantic') = 'array' THEN 1 ELSE 0 END;
                CREATE INDEX IF NOT EXISTS idx_nodes_embedding
                    ON hydro_nodes (tenant_id, user_id, has_embedding);

                CREATE TABLE IF NOT EXISTS space_usage (
                    tenant_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    memories INTEGER NOT NULL DEFAULT 0,
                    embeddings INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (tenant_id, user_id)
                );
                DELETE FROM space_usage;
                INSERT INTO space_usage (tenant_id, user_id, memories, embeddings)
                    SELECT tenant_id, user_id, count(*), COALESCE(sum(has_embedding), 0)
                    FROM hydro_nodes GROUP BY tenant_id, user_id;

                DROP TRIGGER IF EXISTS enforce_space_quota_insert;
                DROP TRIGGER IF EXISTS enforce_space_quota_update;
                CREATE TRIGGER enforce_space_quota_insert BEFORE INSERT ON hydro_nodes
                WHEN NOT EXISTS (SELECT 1 FROM hydro_nodes WHERE tenant_id=NEW.tenant_id AND user_id=NEW.user_id AND node_id=NEW.node_id)
                BEGIN
                    SELECT CASE WHEN EXISTS (SELECT 1 FROM space_quotas q WHERE q.tenant_id=NEW.tenant_id AND q.user_id=NEW.user_id AND q.memories IS NOT NULL AND
                        COALESCE((SELECT u.memories FROM space_usage u WHERE u.tenant_id=NEW.tenant_id AND u.user_id=NEW.user_id), 0) >= q.memories)
                        THEN RAISE(ABORT, 'memory quota exceeded') END;
                    SELECT CASE WHEN NEW.has_embedding = 1 AND EXISTS (SELECT 1 FROM space_quotas q WHERE q.tenant_id=NEW.tenant_id AND q.user_id=NEW.user_id AND q.embeddings IS NOT NULL AND
                        COALESCE((SELECT u.embeddings FROM space_usage u WHERE u.tenant_id=NEW.tenant_id AND u.user_id=NEW.user_id), 0) >= q.embeddings)
                        THEN RAISE(ABORT, 'embedding quota exceeded') END;
                END;
                CREATE TRIGGER enforce_space_quota_update BEFORE UPDATE OF has_embedding ON hydro_nodes
                WHEN OLD.has_embedding = 0 AND NEW.has_embedding = 1
                BEGIN
                    SELECT CASE WHEN EXISTS (SELECT 1 FROM space_quotas q WHERE q.tenant_id=NEW.tenant_id AND q.user_id=NEW.user_id AND q.embeddings IS NOT NULL AND
                        COALESCE((SELECT u.embeddings FROM space_usage u WHERE u.tenant_id=NEW.tenant_id AND u.user_id=NEW.user_id), 0) >= q.embeddings)
                        THEN RAISE(ABORT, 'embedding quota exceeded') END;
                END;
                CREATE TRIGGER maintain_space_usage_insert AFTER INSERT ON hydro_nodes
                BEGIN
                    INSERT OR IGNORE INTO space_usage (tenant_id, user_id, memories, embeddings)
                        VALUES (NEW.tenant_id, NEW.user_id, 0, 0);
                    UPDATE space_usage SET memories = memories + 1, embeddings = embeddings + NEW.has_embedding
                        WHERE tenant_id=NEW.tenant_id AND user_id=NEW.user_id;
                END;
                CREATE TRIGGER maintain_space_usage_update AFTER UPDATE OF has_embedding ON hydro_nodes
                WHEN OLD.has_embedding <> NEW.has_embedding
                BEGIN
                    UPDATE space_usage SET embeddings = embeddings + CASE WHEN NEW.has_embedding = 1 THEN 1 ELSE -1 END
                        WHERE tenant_id=NEW.tenant_id AND user_id=NEW.user_id;
                END;
                CREATE TRIGGER maintain_space_usage_delete AFTER DELETE ON hydro_nodes
                BEGIN
                    UPDATE space_usage SET memories = memories - 1, embeddings = embeddings - OLD.has_embedding
                        WHERE tenant_id=OLD.tenant_id AND user_id=OLD.user_id;
                END;

                DROP TRIGGER IF EXISTS hydro_nodes_immutable_identity;
                ALTER TABLE hydro_nodes DROP COLUMN content_json;
                ALTER TABLE hydro_nodes DROP COLUMN facets_json;
                CREATE TRIGGER hydro_nodes_immutable_identity BEFORE UPDATE ON hydro_nodes
                WHEN OLD.content_hash <> NEW.content_hash
                  OR OLD.world_id <> NEW.world_id
                  OR OLD.zone <> NEW.zone
                  OR OLD.valid_from <> NEW.valid_from
                  OR OLD.observed_at <> NEW.observed_at
                BEGIN
                    SELECT RAISE(ABORT, 'immutable HydroNode identity cannot be changed');
                END;
                DROP TABLE IF EXISTS memory_contracts;
                CREATE INDEX IF NOT EXISTS idx_audit_scope_id ON audit_log (tenant_id, user_id, audit_id);`,
        },
    ];
}

export function apply_migrations(db: Database.Database, now = Date.now()): number[] {
    db.exec(`CREATE TABLE IF NOT EXISTS migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
    )`);
    const completed: number[] = [];
    for (const migration of migrations()) {
        // IMMEDIATE plus the in-lock recheck keeps two processes starting on the same
        // database from applying the same migration twice.
        const apply = db.transaction(() => {
            const applied = db.prepare('SELECT 1 FROM migrations WHERE version = ?').get(migration.version);
            if (applied) return false;
            db.exec(migration.sql);
            db.prepare('INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)')
                .run(migration.version, migration.name, now);
            return true;
        });
        if (apply.immediate()) completed.push(migration.version);
    }
    return completed;
}
