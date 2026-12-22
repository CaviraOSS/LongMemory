#!/usr/bin/env bash
# Smoke-tests a LongMemory container image on a fresh volume and on an older (v1) schema volume.

set -euo pipefail

image="${1:?usage: docker-smoke.sh <image> [port]}"
port="${2:-7331}"
api_key="container-smoke-key"
base_name="longmemory-smoke-$$"
created_containers=()
created_volumes=()

cleanup() {
    for container in "${created_containers[@]:-}"; do
        [ -n "$container" ] && docker rm --force "$container" >/dev/null 2>&1 || true
    done
    for volume in "${created_volumes[@]:-}"; do
        [ -n "$volume" ] && docker volume rm "$volume" >/dev/null 2>&1 || true
    done
}
trap cleanup EXIT

api() {
    local name="$1"
    shift
    curl --fail --silent --show-error "$@"
}

smoke_checks() {
    local volume="$1"
    local label="$2"
    local container="${base_name}-${label}"
    created_containers+=("$container")
    docker run --detach --name "$container" \
        --publish "127.0.0.1:${port}:7331" \
        --volume "${volume}:/data" \
        --env "LONGMEMORY_API_KEY=${api_key}" \
        "$image" >/dev/null

    local attempt
    for attempt in $(seq 1 45); do
        if curl --fail --silent "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
            break
        fi
        if [ "$attempt" -eq 45 ]; then
            echo "container smoke (${label}): /health did not become ready" >&2
            docker logs "$container" >&2 || true
            exit 1
        fi
        sleep 2
    done

    local status
    status="$(curl --silent --output /dev/null --write-out '%{http_code}' \
        -X POST -H 'content-type: application/json' \
        -d '{"text":"unauthenticated","mode":"strict"}' \
        "http://127.0.0.1:${port}/v1/recall")"
    if [ "$status" != "401" ]; then
        echo "container smoke (${label}): expected unauthenticated recall to return 401, got ${status}" >&2
        docker logs "$container" >&2 || true
        exit 1
    fi

    api ingest -X POST \
        -H 'content-type: application/json' \
        -H "x-api-key: ${api_key}" \
        -d '{"text":"Container smoke: the deployment window opens on Tuesday."}' \
        "http://127.0.0.1:${port}/v1/ingest" >/dev/null

    local recall
    recall="$(api recall -X POST \
        -H 'content-type: application/json' \
        -H "x-api-key: ${api_key}" \
        -d '{"text":"When does the deployment window open?","mode":"strict"}' \
        "http://127.0.0.1:${port}/v1/recall")"
    if ! grep -q 'Tuesday' <<<"$recall"; then
        echo "container smoke (${label}): authenticated recall did not return the ingested memory" >&2
        echo "$recall" >&2
        docker logs "$container" >&2 || true
        exit 1
    fi

    local mcp
    mcp="$(api mcp -X POST \
        -H 'content-type: application/json' \
        -H 'accept: application/json, text/event-stream' \
        -H "x-api-key: ${api_key}" \
        -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"container-smoke","version":"1.0.0"}}}' \
        "http://127.0.0.1:${port}/mcp")"
    if ! grep -q '"result"' <<<"$mcp" || ! grep -q '"protocolVersion"' <<<"$mcp"; then
        echo "container smoke (${label}): MCP initialize failed" >&2
        echo "$mcp" >&2
        docker logs "$container" >&2 || true
        exit 1
    fi

    docker stop --time 10 "$container" >/dev/null
    docker rm "$container" >/dev/null
    echo "container smoke (${label}): passed"
}

fresh_volume="${base_name}-fresh"
created_volumes+=("$fresh_volume")
docker volume create "$fresh_volume" >/dev/null
smoke_checks "$fresh_volume" "fresh"

legacy_volume="${base_name}-legacy"
created_volumes+=("$legacy_volume")
docker volume create "$legacy_volume" >/dev/null
docker run --rm --user longmemory --entrypoint node \
    --volume "${legacy_volume}:/data" \
    "$image" --input-type=commonjs -e '
const fs = require("node:fs");
const Database = require("/app/node_modules/better-sqlite3");
const schema = fs.readFileSync("/app/node_modules/longmemory/dist/stores/sqlite/schema.sql", "utf8");
const db = new Database("/data/longmemory.db");
db.exec(schema);
db.prepare("INSERT OR IGNORE INTO migrations (version, name, applied_at) VALUES (1, ?, ?)")
    .run("initial_hydrograph_schema", Date.now());
db.pragma("journal_mode = WAL");
db.close();
'
smoke_checks "$legacy_volume" "legacy-v1"
