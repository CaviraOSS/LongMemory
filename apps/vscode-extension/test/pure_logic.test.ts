/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                     /____/                                 /____/
 *
 *  cavira oss (c) 2026  -  nullure (c) 2026
 *  ----------------------------------------------------------
 *  file  : apps/vscode-extension/test/pure_logic.test.ts
 *  usage : tests the VS Code extension's pure patch, status and markdown logic
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
    change_id,
    merge_file_change,
    redact_patch_line,
    render_agent_change,
    render_file_patch,
    should_capture_path,
    type pending_agent_change,
    type pending_file_change,
} from '../src/agent_changes.js';
import { context_markdown, recall_markdown } from '../src/markdown.js';
import { build_status_bar_model } from '../src/status_bar_model.js';
import type { project_context_result, recall_result, status_result } from '../src/types.js';

const file_change = (overrides: Partial<pending_file_change> = {}): pending_file_change => ({
    path: 'src/app.ts',
    language: 'typescript',
    before: 'const value = 1;\nconst api_key = "old-secret";\nconst keep = true;\n',
    after: 'const value = 2;\nconst api_key = "new-secret";\nconst keep = true;\n',
    changed_at: 1_700_000_000_000,
    ...overrides,
});

test('should_capture_path excludes secrets, binaries and generated trees', () => {
    for (const path of [
        '.env',
        'config/.env.production',
        'home/.npmrc',
        'keys/id_rsa',
        'keys/id_ed25519',
        'secrets/credentials.json',
        'secrets.yaml',
        'cert.pem',
        'node_modules/pkg/index.js',
        'dist/extension.js',
        'src/.longmemory/project.db',
        'assets/logo.png',
        'data/archive.zip',
    ]) {
        assert.equal(should_capture_path(path), false, path);
    }
    for (const path of ['src/app.ts', 'README.md', 'app/settings.json', 'nested/file.test.mjs']) {
        assert.equal(should_capture_path(path), true, path);
    }
});

test('patch lines redact credential-like values and keep normal lines', () => {
    assert.equal(redact_patch_line('const keep = true;'), 'const keep = true;');
    for (const line of [
        'const api_key = "secret";',
        'Authorization: Bearer abc.def.ghi',
        'password: hunter2',
        '-----BEGIN PRIVATE KEY-----',
        'client_secret = "x"',
    ]) {
        assert.equal(redact_patch_line(line), '[redacted credential-like line]', line);
    }
});

test('render_file_patch produces a bounded context diff and redacts secrets', () => {
    const patch = render_file_patch(file_change());
    assert.match(patch, /^--- a\/src\/app\.ts\n\+\+\+ b\/src\/app\.ts\n/);
    assert.match(patch, /@@ -\d+,\d+ \+\d+,\d+ @@/);
    assert.match(patch, /^-const value = 1;$/m);
    assert.match(patch, /^\+const value = 2;$/m);
    assert.doesNotMatch(patch, /old-secret|new-secret/);
    assert.match(patch, /^-\[redacted credential-like line\]$/m);
    assert.equal(render_file_patch(file_change({ before: 'same\n', after: 'same\n' })), '');
    assert.equal(render_file_patch(file_change({ path: '.env' })), '');
});

test('merge_file_change preserves the original baseline and appends unseen paths', () => {
    const first = file_change({ changed_at: 1 });
    const second = file_change({ before: first.after, after: 'const value = 3;\n', changed_at: 2 });
    const merged = merge_file_change([first], second);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.before, first.before);
    assert.equal(merged[0]?.after, second.after);
    assert.equal(merged[0]?.changed_at, 2);
    const appended = merge_file_change(merged, file_change({ path: 'src/new.ts' }));
    assert.deepEqual(appended.map((value) => value.path), ['src/app.ts', 'src/new.ts']);
});

test('change_id is deterministic per agent and timestamp', () => {
    assert.equal(change_id('copilot', 123), change_id('copilot', 123));
    assert.notEqual(change_id('copilot', 123), change_id('codex', 123));
    assert.notEqual(change_id('copilot', 123), change_id('copilot', 124));
    assert.match(change_id('claude', 1), /^[a-f0-9]{16}$/);
});

test('render_agent_change includes metadata, skips unchanged files and truncates by bytes', () => {
    const change: pending_agent_change = {
        id: 'change-1',
        agent: 'claude',
        confidence: 'explicit',
        started_at: 10,
        updated_at: 20,
        files: [file_change(), file_change({ path: 'src/unchanged.ts', before: 'x\n', after: 'x\n' })],
    };
    const rendered = render_agent_change(change, 10_000);
    assert.ok(rendered);
    assert.deepEqual(rendered.metadata, {
        agent: 'claude',
        attribution_confidence: 'explicit',
        files: ['src/app.ts'],
        change_id: 'change-1',
        change_count: 1,
        started_at: 10,
        updated_at: 20,
        truncated: false,
    });
    assert.match(rendered.text, /^AI agent change set\nAgent: claude\nAttribution: explicit\nFiles: 1/);

    const truncated = render_agent_change(change, 96);
    assert.ok(truncated);
    assert.equal(truncated.metadata.truncated, true);
    assert.ok(Buffer.byteLength(truncated.text) <= 96);
    assert.match(truncated.text, /\[patch truncated\]$/);

    assert.equal(render_agent_change({ ...change, files: [file_change({ before: 'x', after: 'y', path: '.env' })] }, 10_000), null);
});

const status = (overrides: Partial<status_result> = {}): status_result => ({
    ok: true,
    project: { id: 'current', name: 'Current', initialized: true },
    db_path: '/workspace/.longmemory/project.db',
    memory: { nodes: 12, active: 9, grounded: 4, superseded: 2, worlds: 3 },
    recent_memories: [],
    unresolved_conflicts: 0,
    ...overrides,
});

test('build_status_bar_model prefers live status and marks conflicts as warnings', () => {
    const idle = build_status_bar_model(status(), { active: null, pending: 0 });
    assert.equal(idle.memory_text, '$(database) Memory 9');
    assert.equal(idle.memory_severity, 'normal');
    assert.match(idle.memory_tooltip, /Current/);
    assert.match(idle.memory_tooltip, /9 active \/ 12 total/);
    assert.equal(idle.activity, null);

    const conflicted = build_status_bar_model(status({ unresolved_conflicts: 2 }), { active: null, pending: 0 });
    assert.equal(conflicted.memory_severity, 'warning');

    const recording = build_status_bar_model(status(), { active: 'copilot', pending: 3 });
    assert.deepEqual(recording.activity, {
        text: '$(record) copilot · $(diff) 3',
        tooltip: 'Recording explicit copilot changes · 3 candidate(s) waiting. Click to manage.',
        review: false,
    });

    const waiting = build_status_bar_model(null, { active: null, pending: 1 });
    assert.equal(waiting.memory_severity, 'normal');
    assert.deepEqual(waiting.activity, {
        text: '$(diff) 1',
        tooltip: '1 AI change candidate waiting for review.',
        review: true,
    });
});

test('build_status_bar_model distinguishes unavailable errors from uninitialized state', () => {
    const unavailable = build_status_bar_model(null, { active: null, pending: 0 }, 'Unable to start LongMemory CLI');
    assert.equal(unavailable.memory_text, '$(warning) Memory');
    assert.equal(unavailable.memory_severity, 'error');
    assert.match(unavailable.memory_tooltip, /Unable to start LongMemory CLI/);

    const uninitialized = build_status_bar_model(null, { active: null, pending: 0 }, 'LongMemory is not initialized. Run Initialize Workspace Memory.');
    assert.equal(uninitialized.memory_text, '$(database) Memory');
    assert.equal(uninitialized.memory_severity, 'normal');
});

test('recall_markdown renders hits and empty states', () => {
    const recall: recall_result = {
        ok: true,
        mode: 'associative',
        query: 'What shipped?',
        hits: [
            { id: 'm1', text: 'Release 2.1.4 shipped on Tuesday.', status: 'active', score: 0.91234, grounded: true, citation: 'docs/release.md' },
            { id: 'm2', text: 'Draft note.', status: 'draft', score: 0.5, grounded: false, citation: null },
        ],
    };
    const rendered = recall_markdown(recall);
    assert.match(rendered, /^\# LongMemory Recall/);
    assert.match(rendered, /\*\*Query:\*\* What shipped\?/);
    assert.match(rendered, /## 1\. ACTIVE · 0\.912/);
    assert.match(rendered, /- Source: docs\/release\.md/);
    assert.match(rendered, /- Grounded: no/);
    assert.match(rendered, /- Source: none/);
    assert.match(recall_markdown({ ...recall, hits: [] }), /No memories passed the selected recall gates\./);
});

test('context_markdown renders optional project context sections', () => {
    const context: project_context_result = {
        ok: true,
        project_id: 'roadmap',
        task: 'Ship release',
        project_summary: 'Summary.',
        current_goal: 'Finish checks.',
        hard_constraints: ['No publish'],
        relevant_architecture: ['Single engine'],
        relevant_files: [{ path: 'src/a.ts', stale: true }, { path: 'src/b.ts' }],
        active_decisions: [{ decision: 'Use SQLite', rationale: 'Durable', current: true }],
        open_tasks: [{ task: 'Run tests', status: 'open' }],
        known_failures: ['Flaky probe'],
        matched_skills: [{
            score: 0.9,
            matched_triggers: ['release'],
            skill: { skill_id: 's1', name: 'Release', description: 'Ship safely', version: 2, instructions: ['Check', 'Tag'], validation: ['No secrets'] },
        }],
        asset_loadout: {
            selected: [{
                asset: { asset_id: 'a1', type: 'skill', name: 'Release', version: 2, content_ref: 'ref' },
                binding: { injection_mode: 'direct', priority: 0.5 },
                annotations: { audience: ['agent'], priority: 0.8, last_modified: '2026-12-22' },
            }],
            excluded: [],
            tokens_used: 10,
            token_budget: 100,
        },
        conflicts: [],
        suggested_next_steps: ['Run release:check'],
    };
    const rendered = context_markdown(context);
    assert.match(rendered, /^\# LongMemory Project Context/);
    assert.match(rendered, /\*\*Task:\*\* Ship release/);
    assert.match(rendered, /## Current Goal\n\nFinish checks\./);
    assert.match(rendered, /- `src\/a\.ts` \(stale\)/);
    assert.match(rendered, /- Use SQLite: Durable/);
    assert.match(rendered, /## Open Tasks/);
    assert.match(rendered, /- \[open\] Run tests/);
    assert.match(rendered, /### Release v2/);
    assert.match(rendered, /1\. Check/);
    assert.match(rendered, /Validation:\n- No secrets/);
    assert.match(rendered, /- \*\*Release\*\* · skill · direct · priority 0\.80/);
    assert.match(rendered, /1\. Run release:check/);

    const minimal = context_markdown({
        ok: true, project_id: 'p', task: 't', project_summary: '', current_goal: '',
        hard_constraints: [], relevant_architecture: [], relevant_files: [], active_decisions: [],
        open_tasks: [], known_failures: [], conflicts: [], suggested_next_steps: [],
    });
    assert.doesNotMatch(minimal, /## Current Goal/);
    assert.doesNotMatch(minimal, /## Matched Skills/);
    assert.doesNotMatch(minimal, /## Equipped Memory Assets/);
});
