import type { ObjectName, ObjectRef, Sort } from '@tauri-bindings';
import type { TableView } from './table-tab';

/** What is needed to open a tab again. Results of queries are not a part of it. */
export type SavedTab =
    | { kind: 'query'; title: string; sql: string }
    | { kind: 'table'; name: ObjectName; view: TableView; filter: string; sort: Sort | null }
    | { kind: 'definition'; title: string; object?: ObjectRef; draft?: string };

export interface SavedTabs {
    tabs: SavedTab[];
    /** Index of the tab on screen. */
    active: number;
}

export interface SavedConnectionState {
    lastDatabase?: string;
    databases: Record<string, SavedTabs>;
}

export interface SavedWorkspace {
    /** By the id of the connection. */
    connections: Record<string, SavedConnectionState>;
    /** The connection used last, and whether it was on screen rather than left for the list. */
    last?: { connection: string; onScreen: boolean };
}

const KEY = 'sucklessdb.workspace';
/** Older versions kept only texts of queries, by `connection/database`. */
const DRAFTS_KEY = 'sucklessdb.drafts';

export function readWorkspace(storage: Storage = localStorage): SavedWorkspace {
    const saved = parse<SavedWorkspace>(storage.getItem(KEY));
    return saved?.connections ? saved : { connections: fromDrafts(parse(storage.getItem(DRAFTS_KEY)) ?? {}) };
}

export function writeWorkspace(workspace: SavedWorkspace, storage: Storage = localStorage) {
    storage.setItem(KEY, JSON.stringify(workspace));
    storage.removeItem(DRAFTS_KEY);
}

function fromDrafts(drafts: Record<string, string[]>): SavedWorkspace['connections'] {
    const connections: SavedWorkspace['connections'] = {};
    for (const [key, queries] of Object.entries(drafts)) {
        const slash = key.indexOf('/');
        const [connection, database] = [key.slice(0, slash), key.slice(slash + 1)];
        connections[connection] ??= { databases: {} };
        connections[connection].databases[database] = {
            tabs: queries.map((sql, i) => ({ kind: 'query', title: `Query ${i + 1}`, sql })),
            active: queries.length - 1,
        };
    }
    return connections;
}

function parse<T>(json: string | null): T | undefined {
    try {
        return JSON.parse(json ?? 'null') ?? undefined;
    } catch {
        return undefined;
    }
}
