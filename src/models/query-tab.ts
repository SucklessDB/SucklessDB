import { computed, signal } from '@angular/core';
import { commands, type QueryResult, type ResultColumn } from '@tauri-bindings';
import { call, isKind, messageOf } from '@/services/backend';
import { GridCursor, type GridData, type GridRow, NO_COLUMNS } from './grid';
import type { OpenDatabase } from './open-database';
import { changesStructure } from './sql';

/** Rows kept from one statement. More are counted, and an export reads all of them. */
export const RESULT_LIMIT = 1000;

export interface QueryError {
    message: string;
    /** 0-based offset into the statement. */
    position?: number;
}

/** One statement that ran, or tried to. */
export class QueryRun implements GridData {
    public readonly cursor = new GridCursor();
    public readonly columns = computed<readonly ResultColumn[]>(() => this.result()?.columns ?? []);
    public readonly rowCount = computed(() => this.result()?.rows.length ?? 0);
    public readonly result = signal<QueryResult | undefined>(undefined);
    public readonly error = signal<QueryError | undefined>(undefined);
    private readonly columnWidths = signal<Record<string, number>>({});
    public readonly widths = { get: this.columnWidths, set: (w: Record<string, number>) => this.columnWidths.set(w) };

    constructor(
        public readonly sql: string,
        /** Where the statement starts in the editor. */
        public readonly offset: number,
    ) {}

    public row(index: number): GridRow {
        return {
            id: `at-${index}`,
            cells: this.result()?.rows[index] ?? [],
            state: 'saved',
            changed: NO_COLUMNS,
            unset: NO_COLUMNS,
        };
    }

    public readOnlyReason() {
        return 'Query results are read-only';
    }
}

/** The editor writes its undo history here while it goes away, which is too late for an output. */
export interface EditorMemory {
    state?: unknown;
}

export interface Statement {
    sql: string;
    offset: number;
}

/** A SQL editor with the results of its last run. */
export class QueryTab {
    public readonly kind = 'query';
    public readonly id = crypto.randomUUID();
    public readonly sql;
    public readonly runs = signal<readonly QueryRun[]>([]);
    public readonly selected = signal(0);
    public readonly planned = signal(0);
    public readonly runningId = signal<string | undefined>(undefined);
    public readonly run = computed(() => this.runs()[this.selected()]);
    public readonly title = signal('');
    /** The editor's undo history, kept while another tab is on screen. */
    public readonly editorMemory: EditorMemory = {};

    constructor(
        public readonly database: OpenDatabase,
        title: string,
        sql = '',
    ) {
        this.sql = signal(sql);
        this.title.set(title);
    }

    /** Runs statements in order and stops at the first that fails. */
    public async execute(statements: readonly Statement[]) {
        if (this.runningId() || !statements.length) return;
        const id = crypto.randomUUID();
        this.runningId.set(id);
        this.runs.set([]);
        this.selected.set(0);
        this.planned.set(statements.length);
        try {
            for (const { sql, offset } of statements) {
                const run = new QueryRun(sql, offset);
                try {
                    run.result.set(await call(commands.runQuery(this.database.ref, id, sql, RESULT_LIMIT)));
                } catch (error) {
                    run.error.set(explain(error));
                }
                this.runs.update(runs => [...runs, run]);
                this.selected.set(this.runs().length - 1);
                if (run.error()) break;
            }
        } finally {
            this.runningId.set(undefined);
        }
        if (statements.some(s => changesStructure(s.sql))) await this.database.reloadCatalog();
    }

    public async cancel() {
        const id = this.runningId();
        if (id) await call(commands.cancelQuery(this.database.ref, id));
    }
}

function explain(error: unknown): QueryError {
    const position = isKind(error, 'query') ? error.detail.position : null;
    return { message: messageOf(error), position: position === null ? undefined : position - 1 };
}
