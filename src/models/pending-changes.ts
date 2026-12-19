import { computed, signal } from '@angular/core';
import type { ObjectName, Relation, RowChange, TableChanges } from '@tauri-bindings';

export type Cell = string | null;

interface CellEdit {
    old: Cell;
    new: Cell;
}

interface TableEdits {
    relation: ObjectName;
    /** By row key, then by column. */
    cells: Record<string, Record<string, CellEdit>>;
    deleted: Record<string, string[]>;
    inserted: InsertedRow[];
}

export interface InsertedRow {
    id: string;
    /** Columns without an entry get their default. */
    values: Record<string, Cell>;
}

type State = Record<string, TableEdits>;

/** Edits of one database that are not saved yet. Every change makes a new state, so undo is a step back. */
export class PendingChanges {
    private readonly history = signal<State[]>([{}]);
    private readonly state = computed(() => this.history().at(-1) ?? {});
    private nextId = 1;

    public readonly count = computed(() => this.list().reduce((sum, table) => sum + table.rows.length, 0));

    /** What has to be sent to the server. */
    public readonly list = computed<TableChanges[]>(() =>
        Object.values(this.state())
            .map(table => ({ relation: table.relation, rows: rowChanges(table) }))
            .filter(table => table.rows.length > 0),
    );

    public cell(relation: ObjectName, rowKey: string, column: string): CellEdit | undefined {
        return this.table(relation)?.cells[rowKey]?.[column];
    }

    public isDeleted(relation: ObjectName, rowKey: string): boolean {
        return !!this.table(relation)?.deleted[rowKey];
    }

    public inserted(relation: ObjectName): InsertedRow[] {
        return this.table(relation)?.inserted ?? [];
    }

    public touches(relation: ObjectName): boolean {
        return this.list().some(t => t.relation.schema === relation.schema && t.relation.name === relation.name);
    }

    public setCell(relation: ObjectName, rowKey: string, column: string, old: Cell, value: Cell) {
        this.edit(relation, table => {
            const { [column]: before, ...others } = table.cells[rowKey] ?? {};
            const original = before ? before.old : old;
            const row = value === original ? others : { ...others, [column]: { old: original, new: value } };
            return { ...table, cells: { ...table.cells, [rowKey]: row } };
        });
    }

    public insert(relation: ObjectName, values: Record<string, Cell> = {}) {
        const row = { id: `new-${this.nextId++}`, values };
        this.edit(relation, table => ({ ...table, inserted: [row, ...table.inserted] }));
    }

    public setInserted(relation: ObjectName, id: string, column: string, value: Cell) {
        const change = (row: InsertedRow) =>
            row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row;
        this.edit(relation, table => ({ ...table, inserted: table.inserted.map(change) }));
    }

    /** Marks rows for deletion, or unmarks them when all are marked. New rows just disappear. */
    public toggleDeleted(relation: ObjectName, rowKeys: string[], insertedIds: string[]) {
        this.edit(relation, table => {
            const restore = rowKeys.length > 0 && rowKeys.every(key => table.deleted[key]);
            const deleted = { ...table.deleted };
            for (const key of rowKeys) {
                if (restore) delete deleted[key];
                else deleted[key] = parseKey(key);
            }
            return { ...table, deleted, inserted: table.inserted.filter(row => !insertedIds.includes(row.id)) };
        });
    }

    public undo(): boolean {
        if (this.history().length < 2) return false;
        this.history.update(all => all.slice(0, -1));
        return true;
    }

    /** Unlike `clear`, which follows saving, this is a step that can be undone. */
    public discard() {
        this.history.update(all => [...all, {}]);
    }

    public clear() {
        this.history.set([{}]);
    }

    private table(relation: ObjectName): TableEdits | undefined {
        return this.state()[tableKey(relation)];
    }

    private edit(relation: ObjectName, change: (table: TableEdits) => TableEdits) {
        const key = tableKey(relation);
        const table = this.state()[key] ?? { relation, cells: {}, deleted: {}, inserted: [] };
        this.history.update(all => [...all, { ...this.state(), [key]: change(table) }]);
    }
}

/** Identifies a row among the edits. Undefined when the table has no key to find it by again. */
export function rowKeyOf(relation: Relation | undefined, row: readonly Cell[]): string | undefined {
    if (!relation?.rowKey.length) return;
    return JSON.stringify(relation.rowKey.map(name => row[relation.columns.findIndex(c => c.name === name)]));
}

export function parseKey(rowKey: string): string[] {
    return JSON.parse(rowKey);
}

function tableKey(relation: ObjectName): string {
    return JSON.stringify([relation.schema, relation.name]);
}

function rowChanges(table: TableEdits): RowChange[] {
    const updates = Object.entries(table.cells)
        .filter(([key, cells]) => !table.deleted[key] && Object.keys(cells).length > 0)
        .map(
            ([key, cells]): RowChange => ({
                kind: 'update',
                key: parseKey(key),
                cells: Object.entries(cells).map(([column, edit]) => ({ column, ...edit })),
            }),
        );
    const deletes = Object.values(table.deleted).map((key): RowChange => ({ kind: 'delete', key }));
    // The newest row is shown first, but rows are written in the order they were added.
    const inserts = table.inserted.toReversed().map(
        (row): RowChange => ({
            kind: 'insert',
            values: Object.entries(row.values).map(([column, value]) => ({ column, value })),
        }),
    );
    return [...deletes, ...updates, ...inserts];
}
