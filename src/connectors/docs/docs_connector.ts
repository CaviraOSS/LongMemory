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
 *  file  : src/connectors/docs/docs_connector.ts
 *  usage : implements the LongMemory docs connector component
 */


import type { Connector, connector_fetch_options, connector_config, connector_list_params, connector_sync_params } from '../../core/connectors/connector.js';
import { public_permission, type connector_permission } from '../../core/connectors/permission.js';
import type { SourceDocument, SourceRef } from '../../core/connectors/source_document.js';
import type { ConnectorSyncItem, HydrographImportPlan, connector_fetch_result, connector_map_context } from '../../core/connectors/source_event.js';
import { memory_cursor_store, type SyncCursor } from '../../core/connectors/sync_cursor.js';
import { map_docs_to_hydrograph } from './docs_mapper.js';

export type docs_connector_config = { documents: SourceDocument[]; permission?: connector_permission };

export class docs_connector implements Connector {
    readonly id = 'docs';
    readonly name = 'Drive / Notion-style documents';
    readonly source_type = 'document';
    private documents = new Map<string, SourceDocument>();
    private readonly cursor = new memory_cursor_store();

    async connect(config: connector_config = {}): Promise<void> {
        const options = config as docs_connector_config;
        this.documents.clear();
        for (const document of options.documents ?? []) {
            this.documents.set(document.external_id, { ...document, permissions: options.permission ?? document.permissions ?? public_permission() });
        }
    }

    async testConnection(): Promise<boolean> { return true; }

    async listSources(params: connector_list_params = {}): Promise<SourceRef[]> {
        params.signal?.throwIfAborted();
        return [...this.documents.values()].slice(0, params.limit ?? this.documents.size).map((document) => ({
            source_type: document.source_type, external_id: document.external_id, kind: 'document', title: document.title, url: document.url,
            parent_external_id: null, version: document.version, checksum: document.checksum, updated_at: document.updated_at, metadata: document.metadata,
        }));
    }

    async fetchSource(ref: SourceRef, options: connector_fetch_options = {}): Promise<connector_fetch_result> {
        options.signal?.throwIfAborted();
        const document = this.documents.get(ref.external_id);
        if (!document) throw new Error(`document not found: ${ref.external_id}`);
        options.signal?.throwIfAborted();
        return structuredClone(document);
    }

    async *sync(params: connector_sync_params): AsyncIterable<ConnectorSyncItem> {
        const refs = await this.listSources({ limit: params.limit, since: params.since, kinds: params.kinds, signal: params.signal });
        params.signal?.throwIfAborted();
        const seen = new Set(refs.map((ref) => ref.external_id));
        for (const ref of refs) {
            params.signal?.throwIfAborted();
            const document = await this.fetchSource(ref, { signal: params.signal }) as SourceDocument;
            params.signal?.throwIfAborted();
            const prior = params.cursor?.items[ref.external_id] ?? null;
            const event = prior ? prior.checksum === document.checksum ? 'unchanged' : 'updated' : 'created';
            yield { id: `${this.id}:${event}:${ref.external_id}:${document.checksum}`, source_type: this.source_type, external_id: ref.external_id, event, recorded_at: document.fetched_at, ref, document, previous_checksum: prior?.checksum ?? null, metadata: {} };
        }
        params.signal?.throwIfAborted();
        for (const [external_id, prior] of Object.entries(params.cursor?.items ?? {})) {
            params.signal?.throwIfAborted();
            if (seen.has(external_id) || prior.deleted) continue;
            const ref: SourceRef = { source_type: this.source_type, external_id, kind: 'document', title: external_id, url: null, parent_external_id: null, version: prior.version, checksum: prior.checksum, updated_at: null, metadata: {} };
            yield { id: `${this.id}:deleted:${external_id}`, source_type: this.source_type, external_id, event: 'deleted', recorded_at: Date.now(), ref, document: null, previous_checksum: prior.checksum, metadata: {} };
        }
    }

    getCursor(): Promise<SyncCursor | null> { return this.cursor.get(); }
    setCursor(cursor: SyncCursor): Promise<void> { return this.cursor.set(cursor); }
    mapToHydrograph(item: ConnectorSyncItem, context: connector_map_context): Promise<HydrographImportPlan> { return map_docs_to_hydrograph(this.id, item, context); }
}