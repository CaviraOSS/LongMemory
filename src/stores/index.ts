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
 *  file  : src/stores/index.ts
 *  usage : implements the LongMemory index component
 */


export type {
    MemoryStore,
    StoreKind,
    memory_maintenance_event,
    NodeQueryOptions,
    IntegrityIssue,
    IntegrityReport,
    space_quota_record,
    space_usage_record,
    AuditAppendEntry,
    ExportNodePage,
    ExportAuditPage,
    PruneOptions,
    PurgeResult,
    KeysetNodesResult,
    StoreFactoryOptions,
    StoreFactory,
} from '../core/store.js';
export { execute_edge_transaction } from '../core/store.js';

export function stores_ready(): true {
    return true;
}

export * from './sqlite/index.js';
