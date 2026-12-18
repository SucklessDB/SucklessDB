import { computed, type Signal, signal } from '@angular/core';
import type { Column, ObjectName, ResultColumn } from '@tauri-bindings';
import type { Cell } from './pending-changes';

export interface GridRow {
    /** Stable while the row stays loaded. */
    id: string;
    cells: readonly Cell[];
    state: 'saved' | 'new' | 'deleted';
    /** Columns with an unsaved value. */
    changed: ReadonlySet<number>;
    /** Columns of a new row that will get their default. */
    unset: ReadonlySet<number>;
}

/** Where a foreign key leads. */
export interface RowLink {
    relation: ObjectName;
    filter: string;
    label: string;
}

/** What the grid needs from whoever owns the rows. Optional parts turn features off. */
export interface GridData {
    readonly columns: Signal<readonly ResultColumn[]>;
    readonly rowCount: Signal<number>;
    row(index: number): GridRow;
    sortOf?(column: number): 'asc' | 'desc' | undefined;
    toggleSort?(column: number): void;
    link?(row: GridRow, column: number): RowLink | undefined;
    isLink?(column: number): boolean;
    /** Tables whose rows point at this one. */
    incoming?(row: GridRow): RowLink[];
    /** Why a cell cannot be edited, or undefined when it can. */
    readOnlyReason?(row: GridRow, column: number): string | undefined;
    setCell?(row: GridRow, column: number, value: Cell): void;
    definitionOf?(column: number): Column | undefined;
    loadMore?(): void;
    widths?: { get(): Record<string, number>; set(widths: Record<string, number>): void };
}

/** Cursor and selection. Lives with the tab, so it is still there after switching away and back. */
export class GridCursor {
    public readonly row = signal(0);
    public readonly column = signal(0);
    /** The other end of a selection of rows. */
    public readonly anchor = signal<number | undefined>(undefined);
    public readonly detailOpen = signal(false);

    public readonly range = computed(() => {
        const [a, b] = [this.anchor() ?? this.row(), this.row()];
        return { first: Math.min(a, b), last: Math.max(a, b) };
    });

    public reset() {
        this.row.set(0);
        this.anchor.set(undefined);
    }

    public moveTo(row: number, column: number, data: GridData, extend = false) {
        this.anchor.update(anchor => (extend ? (anchor ?? this.row()) : undefined));
        this.row.set(clamp(row, data.rowCount()));
        this.column.set(clamp(column, data.columns().length));
    }

    public selectAll(data: GridData) {
        this.anchor.set(0);
        this.row.set(Math.max(0, data.rowCount() - 1));
    }
}

function clamp(value: number, count: number): number {
    return Math.max(0, Math.min(value, count - 1));
}

export const NO_COLUMNS: ReadonlySet<number> = new Set();
