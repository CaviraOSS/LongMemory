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
 *  file  : src/core/migration/legacy_mapper.test.ts
 *  usage : tests legacy migration embedding config, projects, and overwrite handling
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create_memory } from '../create_memory.js';
import { project_memory } from '../project/project_memory.js';
import { migrate_legacy } from './legacy_mapper.js';
import { run_cli_app } from '../../cli/cli_app.js';

function with_temp_dir(fn: (dir: string) => Promise<void>) {
    return async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lm-migrate-'));
        try {
            await fn(dir);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    };
}

function write_legacy_json(path: string, records: Array<Record<string, unknown>>) {
    writeFileSync(path, JSON.stringify({ memories: records }, null, 2), 'utf8');
}

async function seed_existing_db(path: string, text: string, dimension = 32) {
    const memory = create_memory({ store: 'sqlite', db_path: path, embedding_dimension: dimension });
    try {
        await memory.ingest({
            id: 'stale:1',
            user_id: 'old-user',
            text,
            contract: { requires_grounding: false, source_required: false },
        });
    } finally {
        await memory.close();
    }
}

test('migrate_legacy threads custom embedding dimensions, keeps verification read-only, and creates project worlds', with_temp_dir(async (dir) => {
    const source = join(dir, 'legacy.json');
    const dest = join(dir, 'migrated.db');
    write_legacy_json(source, [
        { id: 'rec-1', user_id: 'alice', project_id: 'alpha', content: 'Alpha deploys on Tuesdays.', created_at: 1_700_000_000_000 },
        { id: 'rec-2', user_id: 'alice', project_id: 'beta', content: 'Beta uses PostgreSQL 16.', created_at: 1_700_000_010_000 },
    ]);

    const report = await migrate_legacy({
        from: source,
        to: dest,
        memory_config: { embedding_dimension: 16 },
    });

    assert.equal(report.benchmark_result.passed, true);
    assert.equal(report.imported_nodes, 2);
    assert.equal(report.errors.length, 0);

    const memory = create_memory({ store: 'sqlite', db_path: dest, embedding_dimension: 16, readonly: true });
    try {
        const explained = await memory.explain(report.imported_node_ids[0]);
        assert.equal(explained.node?.vectors.semantic?.length, 16);
        const projects = new project_memory({ memory, tenant_id: 'default', project_id: 'alpha', name: 'alpha', readonly: true });
        const alpha = await projects.openProject({ tenant_id: 'default', project_id: 'alpha', name: 'alpha' });
        const beta = await projects.openProject({ tenant_id: 'default', project_id: 'beta', name: 'beta' });
        assert.equal(alpha.project_id, 'alpha');
        assert.equal(beta.project_id, 'beta');
        const recalled = await memory.recall({
            text: 'Alpha deploys on Tuesdays',
            mode: 'strict',
            world_id: alpha.root_world_id,
            permission_context: { user_id: 'alice', project_ids: ['alpha'] },
        });
        assert.ok('items' in recalled && recalled.items.some((item) => item.node.content.raw.includes('Alpha deploys')));
    } finally {
        await memory.close();
    }
}));

test('migrate_legacy refuses an existing non-empty destination without overwrite and replaces it cleanly with overwrite', with_temp_dir(async (dir) => {
    const source = join(dir, 'legacy.json');
    const dest = join(dir, 'existing.db');
    write_legacy_json(source, [
        { id: 'fresh-1', user_id: 'alice', project_id: 'alpha', content: 'Fresh migrated record.', created_at: 1_700_000_000_000 },
    ]);
    await seed_existing_db(dest, 'Stale record from previous database.', 32);
    writeFileSync(`${dest}-wal`, 'stale-wal-bytes');
    writeFileSync(`${dest}-shm`, 'stale-shm-bytes');

    await assert.rejects(
        migrate_legacy({ from: source, to: dest, memory_config: { embedding_dimension: 16 } }),
        /migration destination already exists:.*--overwrite/,
    );

    const report = await migrate_legacy({
        from: source,
        to: dest,
        overwrite: true,
        memory_config: { embedding_dimension: 16 },
    });

    assert.equal(report.benchmark_result.passed, true);
    assert.equal(report.imported_nodes, 1);
    assert.equal(report.errors.length, 0);

    const memory = create_memory({ store: 'sqlite', db_path: dest, embedding_dimension: 16, readonly: true });
    try {
        const stale = await memory.explain('stale:1');
        assert.equal(stale.node, null, 'stale record from overwritten DB must not remain');
        const fresh = await memory.explain(report.imported_node_ids[0]);
        assert.equal(fresh.node?.vectors.semantic?.length, 16);
        assert.match(fresh.node?.content.raw ?? '', /Fresh migrated record/);
    } finally {
        await memory.close();
    }
}));

test('migrate_legacy keeps existing destination untouched when source is missing and rejects directory destinations', with_temp_dir(async (dir) => {
    const existing = join(dir, 'existing.db');
    const missing = join(dir, 'does-not-exist.json');
    const dest_dir = join(dir, 'dest-dir');
    mkdirSync(dest_dir);
    writeFileSync(existing, 'keep-me', 'utf8');

    await assert.rejects(
        migrate_legacy({ from: missing, to: existing, overwrite: true }),
        /migration source not found/,
    );
    assert.equal(readFileSync(existing, 'utf8'), 'keep-me');

    const source = join(dir, 'legacy.json');
    write_legacy_json(source, [{ id: 'rec-1', content: 'Hello world.' }]);
    await assert.rejects(
        migrate_legacy({ from: source, to: dest_dir, overwrite: true }),
        /migration destination is a directory/,
    );
}));

test('migrate_legacy copies a hydrograph database and overwrites an existing destination cleanly', with_temp_dir(async (dir) => {
    const source = join(dir, 'source-hydro.db');
    const dest = join(dir, 'dest-hydro.db');
    await seed_existing_db(source, 'Hydrograph source memory.', 16);
    await seed_existing_db(dest, 'Old destination memory.', 32);

    const report = await migrate_legacy({
        from: source,
        to: dest,
        overwrite: true,
        memory_config: { embedding_dimension: 16 },
    });

    assert.equal(report.source_format, 'hydrograph');
    assert.equal(report.benchmark_result.passed, true);
    assert.equal(report.imported_nodes, 1);

    const memory = create_memory({ store: 'sqlite', db_path: dest, embedding_dimension: 16, readonly: true });
    try {
        const explained = await memory.explain('stale:1');
        assert.equal(explained.node?.vectors.semantic?.length, 16);
        assert.match(explained.node?.content.raw ?? '', /Hydrograph source memory/);
    } finally {
        await memory.close();
    }
}));

test('CLI migrate command honors configured embeddings and requires --overwrite for an existing destination', with_temp_dir(async (dir) => {
    const source = join(dir, 'legacy.json');
    const dest = join(dir, 'cli-migrated.db');
    const report_path = join(dir, 'report.json');
    write_legacy_json(source, [
        { id: 'cli-1', user_id: 'alice', project_id: 'cli-proj', content: 'CLI migrated fact.', created_at: 1_700_000_000_000 },
    ]);
    await seed_existing_db(dest, 'Pre-existing database content.', 32);

    const run = async (extra: string[]) => {
        const stdout: string[] = [];
        const stderr: string[] = [];
        const code = await run_cli_app(
            ['migrate', '--from', source, '--to', dest, '--report', report_path, '--json', ...extra],
            { LONGMEMORY_EMBEDDING_PROVIDER: 'synthetic', LONGMEMORY_EMBEDDING_TIER: 'fast', LONGMEMORY_EMBEDDING_DIMENSION: '16' },
            { stdout: (value) => stdout.push(value), stderr: (value) => stderr.push(value), terminal: false },
        );
        return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
    };

    const blocked = await run([]);
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.stderr, /--overwrite/);

    const replaced = await run(['--overwrite']);
    assert.equal(replaced.code, 0, replaced.stderr);
    const payload = JSON.parse(replaced.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.imported_nodes, 1);
    assert.equal(existsSync(report_path), true);

    const memory = create_memory({ store: 'sqlite', db_path: dest, embedding_dimension: 16, readonly: true });
    try {
        const explained = await memory.explain(payload.imported_node_ids[0]);
        assert.equal(explained.node?.vectors.semantic?.length, 16);
    } finally {
        await memory.close();
    }
}));

test('migrate_legacy keeps the destination when the source has no usable records', with_temp_dir(async (dir) => {
    const source = join(dir, 'garbage.json');
    const existing = join(dir, 'existing.db');
    writeFileSync(source, 'not a legacy export', 'utf8');
    writeFileSync(existing, 'keep-me', 'utf8');
    await assert.rejects(migrate_legacy({ from: source, to: existing, overwrite: true }), /no usable records/);
    assert.equal(readFileSync(existing, 'utf8'), 'keep-me');
}));

test('CLI migrate rejects --dry-run without touching the destination', with_temp_dir(async (dir) => {
    const source = join(dir, 'legacy.json');
    const existing = join(dir, 'existing.db');
    write_legacy_json(source, [{ id: 'rec-1', content: 'Hello world.' }]);
    writeFileSync(existing, 'keep-me', 'utf8');
    const code = await run_cli_app(['migrate', '--from', source, '--to', existing, '--overwrite', '--dry-run'], {}, { stdout: () => {}, stderr: () => {}, terminal: false });
    assert.notEqual(code, 0);
    assert.equal(readFileSync(existing, 'utf8'), 'keep-me');
}));
