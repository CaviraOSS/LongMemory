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
*  file  : tools/check-release-package.mjs
*  usage : checks that the npm tarball contains build outputs and no test artifacts
*/

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repo_root = fileURLToPath(new URL('..', import.meta.url));
const errors = [];

if (!existsSync(`${repo_root}/dist/index.js`)) {
    console.error('release:package failed: dist/index.js is missing; run pnpm build before checking the package.');
    process.exit(1);
}

let packed;
try {
    const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: repo_root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    packed = JSON.parse(output);
} catch (error) {
    console.error(`release:package failed: npm pack --dry-run did not complete: ${error.stderr?.toString().trim() || error.message}`);
    process.exit(1);
}

const manifest = Array.isArray(packed) ? packed[0] : Object.values(packed ?? {})[0];
const files = Array.isArray(manifest?.files)
    ? manifest.files.map((entry) => entry.path).filter((path) => typeof path === 'string')
    : [];

if (files.length === 0) {
    errors.push('npm pack --dry-run reported no files');
}

for (const required of ['dist/index.js', 'dist/index.d.ts', 'dist/cli/index.js']) {
    if (!files.includes(required)) errors.push(`packed tarball is missing "${required}"`);
}

const test_artifacts = files.filter((path) => /(^|\/)[^/]*\.(test|spec)\.[^/]+$/.test(path));
if (test_artifacts.length) {
    errors.push(`packed tarball contains test artifacts: ${test_artifacts.slice(0, 10).join(', ')}${test_artifacts.length > 10 ? ` (+${test_artifacts.length - 10} more)` : ''}`);
}

if (errors.length) {
    console.error('release:package failed:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
}
console.log(`release:package: ${files.length} packed files verified, no test artifacts.`);
