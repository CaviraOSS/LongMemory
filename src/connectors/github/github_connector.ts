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
 *  file  : src/connectors/github/github_connector.ts
 *  usage : implements the LongMemory github connector component
 */


import type { connector_list_params } from '../../core/connectors/connector.js';
import type { SourceRef } from '../../core/connectors/source_document.js';
import type { source_item_kind } from '../transports/types.js';
import type { connector_map_context, ConnectorSyncItem, HydrographImportPlan } from '../../core/connectors/source_event.js';
import { github_transport, type github_repository_snapshot, type github_transport_options } from '../transports/github.js';
import { adapter_connector } from '../adapter_connector.js';
import { map_github_to_hydrograph } from './github_mapper.js';
import { createHash } from 'node:crypto';

export class github_connector extends adapter_connector {
    readonly id = 'github';
    readonly name = 'GitHub';
    readonly source_type = 'github';
    readonly cursor_key: string;
    private readonly repository_name: string;
    private readonly github: github_transport;

    constructor(options: github_transport_options) {
        const github = new github_transport(options);
        super(github);
        this.cursor_key = `github:${createHash('sha256').update(JSON.stringify([options.base_url ?? 'https://api.github.com', options.owner, options.repo, options.ref ?? 'HEAD'])).digest('hex')}`;
        this.github = github;
        this.repository_name = `${options.owner}/${options.repo}`;
    }

    inspectRepository(options: { analyze_files?: boolean; max_files?: number; signal?: AbortSignal } = {}): Promise<github_repository_snapshot> {
        return this.github.inspect_repository(options);
    }

    listSources(params: connector_list_params = {}): Promise<SourceRef[]> {
        return super.listSources({ ...params, kinds: params.kinds ?? ['repository', 'file', 'issue', 'pull_request', 'commit', 'document'] });
    }

    protected override sync_kind_groups(kinds: SourceRef['kind'][] | undefined): Array<source_item_kind[]> {
        const mapping: Partial<Record<SourceRef['kind'], source_item_kind[]>> = {
            repository: ['repository'], folder: ['directory'], file: ['file'], issue: ['issue'],
            pull_request: ['pull_request'], commit: ['commit'], document: ['document', 'release'], page: ['page'], message: ['message'],
        };
        return [...new Set((kinds ?? ['repository', 'file', 'issue', 'pull_request', 'commit', 'document']).flatMap((kind) => mapping[kind] ?? []))].map((kind) => [kind]);
    }

    mapToHydrograph(item: ConnectorSyncItem, context: connector_map_context): Promise<HydrographImportPlan> {
        return map_github_to_hydrograph(this.id, item, context, this.repository_name);
    }
}

export type github_connector_options = github_transport_options;
export type github_connector_snapshot = github_repository_snapshot;
