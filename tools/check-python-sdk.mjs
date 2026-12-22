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
 *  file  : tools/check-python-sdk.mjs
 *  usage : validates the Python HTTP SDK package structure, syntax, versions and tests
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo_root = fileURLToPath(new URL('..', import.meta.url));
const sdk_root = join(repo_root, 'packages/longmemory-py');
const errors = [];
const require_python = process.argv.includes('--require-python') || process.env.CI === 'true' || process.env.CI === '1';

const pyproject_path = join(sdk_root, 'pyproject.toml');
let pyproject_version = null;
if (!existsSync(pyproject_path)) errors.push('packages/longmemory-py/pyproject.toml is missing');
else {
    const pyproject = readFileSync(pyproject_path, 'utf8');
    if (!/name\s*=\s*"[^"]+"/.test(pyproject)) errors.push('pyproject.toml is missing [project].name');
    const version_match = /\[project\]([\s\S]*?)(?:\n\[|$)/.exec(pyproject)?.[1].match(/^version\s*=\s*"([^"]+)"/m);
    pyproject_version = version_match?.[1] ?? null;
    if (!pyproject_version) errors.push('pyproject.toml is missing [project].version');
}

const src_root = join(sdk_root, 'src');
function list_py_files(dir) {
    if (!existsSync(dir)) return [];
    const files = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) files.push(...list_py_files(full));
        else if (entry.endsWith('.py')) files.push(full);
    }
    return files;
}

const py_files = list_py_files(src_root);
if (py_files.length === 0) errors.push('packages/longmemory-py/src contains no .py files');

const init_path = join(src_root, 'longmemory/__init__.py');
const client_path = join(src_root, 'longmemory/client.py');
if (existsSync(init_path) && pyproject_version) {
    const init_version = /__version__\s*=\s*"([^"]+)"/.exec(readFileSync(init_path, 'utf8'))?.[1];
    if (init_version !== pyproject_version) errors.push(`__init__.py __version__ "${init_version}" does not match pyproject.toml version "${pyproject_version}"`);
}
if (existsSync(client_path) && pyproject_version) {
    const user_agent_version = /longmemory-sdk\/([0-9A-Za-z.+-]+)/.exec(readFileSync(client_path, 'utf8'))?.[1];
    if (user_agent_version !== pyproject_version) errors.push(`client.py User-Agent version "${user_agent_version}" does not match pyproject.toml version "${pyproject_version}"`);
}

function find_python() {
    for (const candidate of ['python3', 'python']) {
        try {
            const result = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
            if (result.status === 0) return candidate;
        } catch {
            // try the next candidate
        }
    }
    return null;
}

const python = find_python();
if (!python) {
    const message = 'sdk:python:check: no python interpreter found on PATH';
    if (require_python) errors.push(`${message}; install Python 3.9+ (the check fails in CI).`);
    else console.warn(`${message}; skipping syntax and SDK tests.`);
} else {
    const python_env = {
        ...process.env,
        PYTHONPATH: src_root,
        PYTHONDONTWRITEBYTECODE: '1',
    };
    for (const file of py_files) {
        const result = spawnSync(python, ['-m', 'py_compile', file], { encoding: 'utf8', env: python_env });
        if (result.status !== 0) {
            errors.push(`${file.slice(repo_root.length + 1)} failed to compile: ${(result.stderr || result.stdout || '').trim()}`);
        }
    }

    const tests_dir = join(sdk_root, 'tests');
    if (!existsSync(tests_dir)) {
        errors.push('packages/longmemory-py/tests is missing');
    } else {
        const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', tests_dir, '-p', 'test_*.py', '-v'], {
            cwd: repo_root,
            encoding: 'utf8',
            env: python_env,
        });
        if (result.error) errors.push(`failed to run Python SDK tests: ${result.error.message}`);
        else if (result.status !== 0) {
            errors.push(`Python SDK tests failed:\n${`${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').map((line) => `    ${line}`).join('\n')}`);
        }
    }
}

if (errors.length) {
    console.error('sdk:python:check failed:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
}
console.log(`sdk:python:check: ${py_files.length} file(s) valid${python ? ' and SDK tests passed' : ''}.`);
