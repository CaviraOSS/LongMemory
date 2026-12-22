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
*  file  : tools/run-coverage.mjs
*  usage : runs the core test suite under Node's experimental coverage and enforces floors
*/

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo_root = fileURLToPath(new URL('..', import.meta.url));

// Initial conservative floors. They are intentionally below the measured suite baseline so that
// landing coverage cannot fail on unrelated churn; raise them as coverage improves.
const thresholds = {
    lines: Number(process.env.LONGMEMORY_COVERAGE_MIN_LINES ?? 40),
    branches: Number(process.env.LONGMEMORY_COVERAGE_MIN_BRANCHES ?? 40),
    functions: Number(process.env.LONGMEMORY_COVERAGE_MIN_FUNCTIONS ?? 30),
};

for (const [name, value] of Object.entries(thresholds)) {
    if (!Number.isFinite(value) || value < 0 || value > 100) {
        console.error(`coverage: ${name} threshold must be a number between 0 and 100 (got ${value})`);
        process.exit(1);
    }
}

const collect_tests = (directory) => readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
        const full = join(directory, entry.name);
        if (entry.isDirectory()) return collect_tests(full);
        return entry.name.endsWith('.test.ts') ? [relative(repo_root, full)] : [];
    })
    .sort();

const test_files = collect_tests(join(repo_root, 'src'));
if (test_files.length === 0) {
    console.error('coverage: no src/**/*.test.ts files found');
    process.exit(1);
}

const result = spawnSync(process.execPath, [
    '--import', 'tsx',
    '--test',
    '--experimental-test-coverage',
    '--test-coverage-exclude=**/*.test.ts',
    `--test-coverage-lines=${thresholds.lines}`,
    `--test-coverage-branches=${thresholds.branches}`,
    `--test-coverage-functions=${thresholds.functions}`,
    ...test_files,
], {
    cwd: repo_root,
    stdio: 'inherit',
    env: process.env,
});

if (result.error) {
    console.error(`coverage: failed to start test runner: ${result.error.message}`);
    process.exit(1);
}
if (result.signal) {
    console.error(`coverage: test runner terminated by ${result.signal}`);
    process.exit(1);
}
process.exit(result.status ?? 1);
