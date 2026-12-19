import { computed, linkedSignal, signal, untracked } from '@angular/core';
import {
    commands,
    type ObjectName,
    type ObjectRef,
    type ResultColumn,
    type RowSelection,
    type Sort,
} from '@tauri-bindings';
import { call, messageOf } from '@/services/backend';
import { GridCursor, type GridData, type GridRow, NO_COLUMNS, type RowLink } from './grid';
import { displayName, findRelation, sameName } from './names';
import { DefinitionTab } from './object-tabs';
import type { OpenDatabase } from './open-database';
import { type Cell, rowKeyOf } from './pending-changes';

export type TableView = 'data' | 'structure';

const FILTER_DELAY = 300;

/** A table or view, its loaded rows and how they are filtered. */
export class TableTab implements GridData {
    public readonly kind = 'table';
    public readonly id = crypto.randomUUID();
    public readonly cursor = new GridCursor();
    public readonly view = signal<TableView>('data');
    public readonly filter = signal('');
    public readonly filterOpen = signal(false);
    public readonly sort = signal<Sort | null>(null);
    public readonly loading = signal(false);
    public readonly error = signal<string | undefined>(undefined);
    public readonly elapsedMs = signal(0);
    /** Null while counting, or when counting takes too long. */
    public readonly total = signal<number | null>(null);
    public readonly hasMore = signal(false);
    public readonly columns = signal<readonly ResultColumn[]>([]);

    /** The tab this one was opened from by following a link. */
    public openedFrom?: string;

    private readonly loaded = signal<readonly (readonly Cell[])[]>([]);
    private request = 0;
    private filterTimer?: ReturnType<typeof setTimeout>;

    public readonly relation = computed(() => findRelation(this.database.catalog(), this.name()));
    public readonly title = computed(() => displayName(this.name(), this.database.catalog()));
    public readonly isTable = computed(() => this.relation()?.kind === 'table');
    public readonly loadedCount = computed(() => this.loaded().length);
    private readonly inserted = computed(() => this.database.changes.inserted(this.name()));
    public readonly rowCount = computed(() => this.inserted().length + this.loaded().length);

    public readonly name;

    constructor(
        public readonly database: OpenDatabase,
        name: ObjectName,
    ) {
        this.name = signal(name);
    }

    public readonly object = computed<ObjectRef>(() => {
        const relation = this.relation();
        return !relation || relation.kind === 'table'
            ? { kind: 'table', name: this.name() }
            : { kind: 'view', name: this.name(), materialized: relation.kind === 'materializedView' };
    });

    /** Its SQL. Read again whenever the structure changes, but what is being written stays. */
    public readonly definition = linkedSignal<ObjectRef, DefinitionTab>({
        source: this.object,
        computation: (object, previous) =>
            untracked(() => {
                const before = previous?.value;
                const draft = before?.saving() ? undefined : before?.draft();
                return new DefinitionTab(this.database, this.title(), object, draft);
            }),
    });

    public get selection(): RowSelection {
        return { relation: this.name(), filter: this.filter(), sort: this.sort() };
    }

    /** False for a tab from the last time that was not on screen yet. */
    public get wasRead(): boolean {
        return this.request > 0;
    }

    public async reload() {
        clearTimeout(this.filterTimer);
        const request = ++this.request;
        this.loading.set(true);
        this.total.set(null);
        try {
            const page = await call(commands.fetchRows(this.database.ref, this.selection, 0, this.database.pageSize()));
            if (request !== this.request) return;
            this.columns.set(page.columns);
            this.loaded.set(page.rows);
            this.hasMore.set(page.hasMore);
            this.elapsedMs.set(page.elapsedMs);
            this.error.set(undefined);
            this.cursor.row.update(row => Math.max(0, Math.min(row, this.rowCount() - 1)));
            if (!page.hasMore) this.total.set(page.rows.length);
            else this.count(request);
        } catch (error) {
            if (request !== this.request) return;
            this.error.set(messageOf(error));
            this.loaded.set([]);
            this.hasMore.set(false);
        } finally {
            if (request === this.request) this.loading.set(false);
        }
    }

    public async loadMore() {
        if (!this.hasMore() || this.loading()) return;
        const request = this.request;
        this.loading.set(true);
        try {
            const page = await call(
                commands.fetchRows(this.database.ref, this.selection, this.loaded().length, this.database.pageSize()),
            );
            if (request !== this.request) return;
            this.loaded.update(rows => [...rows, ...page.rows]);
            this.hasMore.set(page.hasMore);
        } catch (error) {
            // What is loaded stays; scrolling down again retries.
            if (request === this.request) this.database.notify(messageOf(error));
        } finally {
            if (request === this.request) this.loading.set(false);
        }
    }

    private async count(request: number) {
        const total = await call(commands.countRows(this.database.ref, this.selection)).catch(() => null);
        if (request === this.request) this.total.set(total);
    }

    /** Waits for a pause in typing before asking the server. */
    public typeFilter(filter: string) {
        this.filter.set(filter);
        this.cursor.reset();
        clearTimeout(this.filterTimer);
        this.filterTimer = setTimeout(() => this.reload(), FILTER_DELAY);
    }

    public setFilter(filter: string) {
        this.filter.set(filter);
        this.filterOpen.set(false);
        this.cursor.reset();
        this.reload();
    }

    public sortOf(column: number) {
        const sort = this.sort();
        if (!sort || sort.column !== this.columns()[column]?.name) return;
        return sort.descending ? 'desc' : 'asc';
    }

    /** Ascending, descending, off. */
    public toggleSort(column: number) {
        const name = this.columns()[column]?.name;
        if (!name) return;
        const current = this.sortOf(column);
        this.sort.set(current === 'desc' ? null : { column: name, descending: current === 'asc' });
        this.reload();
    }

    public row(index: number): GridRow {
        const inserted = this.inserted()[index];
        if (inserted) {
            const names = this.columns().map(c => c.name);
            const set = (name: string) => name in inserted.values;
            return {
                id: inserted.id,
                cells: names.map(name => inserted.values[name] ?? null),
                state: 'new',
                changed: columnsWhere(names, set),
                unset: columnsWhere(names, name => !set(name)),
            };
        }
        const position = index - this.inserted().length;
        const cells = this.loaded()[position] ?? [];
        const key = rowKeyOf(this.relation(), cells);
        if (key === undefined)
            return { id: `at-${position}`, cells, state: 'saved', changed: NO_COLUMNS, unset: NO_COLUMNS };

        const { changes } = this.database;
        const edits = this.columns().map(c => changes.cell(this.name(), key, c.name));
        const changed = edits.some(Boolean) ? columnsWhere(edits, Boolean) : NO_COLUMNS;
        return {
            id: key,
            cells: changed.size ? cells.map((cell, i) => (edits[i] ? edits[i].new : cell)) : cells,
            state: changes.isDeleted(this.name(), key) ? 'deleted' : 'saved',
            changed,
            unset: NO_COLUMNS,
        };
    }

    /** Rows as the server has them. New rows are not there yet. */
    public savedRows(first: number, last: number): readonly (readonly Cell[])[] {
        const added = this.inserted().length;
        return this.loaded().slice(Math.max(0, first - added), Math.max(0, last + 1 - added));
    }

    public selectedRows(): GridRow[] {
        const { first, last } = this.cursor.range();
        if (!this.rowCount()) return [];
        return Array.from({ length: last - first + 1 }, (_, i) => this.row(first + i));
    }

    public readOnlyReason(row: GridRow, column: number): string | undefined {
        const relation = this.relation();
        const definition = relation?.columns[column];
        if (!relation || !definition) return 'This table no longer exists';
        if (relation.kind !== 'table') return 'Views are read-only';
        if (definition.kind === 'binary') return 'Binary values cannot be edited here';
        if (row.state === 'deleted') return 'This row will be deleted';
        if (row.state === 'new') return;
        if (!relation.rowKey.length) return 'This table has no primary key, so a row cannot be found again safely';
        if (relation.rowKey.includes(definition.name)) return 'The primary key cannot be changed';
        if (definition.generated) return `${definition.name} is filled in by the database`;
        return;
    }

    public setCell(row: GridRow, column: number, value: Cell) {
        const name = this.columns()[column].name;
        const { changes } = this.database;
        if (row.state === 'new') changes.setInserted(this.name(), row.id, name, value);
        else if (value !== row.cells[column]) changes.setCell(this.name(), row.id, name, row.cells[column], value);
    }

    public definitionOf(column: number) {
        return this.relation()?.columns[column];
    }

    public insertRow(copyOf?: GridRow) {
        const values: Record<string, Cell> = {};
        for (const [i, column] of (this.relation()?.columns ?? []).entries()) {
            const skip =
                !copyOf ||
                column.generated ||
                column.kind === 'binary' ||
                (this.relation()?.rowKey.includes(column.name) && column.default);
            if (!skip && !copyOf.unset.has(i)) values[column.name] = copyOf.cells[i];
        }
        this.database.changes.insert(this.name(), values);
        const first = this.relation()?.columns.findIndex(c => !c.generated) ?? 0;
        this.cursor.moveTo(0, Math.max(0, first), this);
    }

    public toggleDeleted() {
        const rows = this.selectedRows();
        const saved = rows.filter(r => r.state !== 'new').map(r => r.id);
        const added = rows.filter(r => r.state === 'new').map(r => r.id);
        this.database.changes.toggleDeleted(this.name(), saved, added);
    }

    public isLink(column: number): boolean {
        const name = this.columns()[column]?.name;
        return !!this.relation()?.foreignKeys.some(k => k.columns.includes(name));
    }

    public link(row: GridRow, column: number): RowLink | undefined {
        const name = this.columns()[column]?.name;
        const relation = this.relation();
        // A column can be part of several keys; the narrowest one says the most about it.
        const key = relation?.foreignKeys
            .filter(k => k.columns.includes(name))
            .sort((a, b) => a.columns.length - b.columns.length)[0];
        if (!relation || !key) return;
        const values = key.columns.map(c => row.cells[relation.columns.findIndex(x => x.name === c)]);
        if (values.some(v => v === null || v === undefined)) return;
        return {
            relation: key.target,
            filter: key.targetColumns.map((target, i) => condition(target, values[i])).join(' and '),
            label: `${displayName(key.target, this.database.catalog())} ${values.join(', ')}`,
        };
    }

    public incoming(row: GridRow): RowLink[] {
        const relation = this.relation();
        if (!relation) return [];
        return (this.database.catalog()?.relations ?? []).flatMap(other =>
            other.foreignKeys
                .filter(key => sameName(key.target, relation.name))
                .flatMap(key => {
                    const values = key.targetColumns.map(c => row.cells[relation.columns.findIndex(x => x.name === c)]);
                    if (values.some(v => v === null || v === undefined)) return [];
                    const filter = key.columns.map((c, i) => condition(c, values[i])).join(' and ');
                    return [{ relation: other.name, filter, label: displayName(other.name, this.database.catalog()) }];
                }),
        );
    }

    public readonly widths = {
        get: () => this.database.settings.value().columnWidths[this.widthsKey()] ?? {},
        set: (widths: Record<string, number>) => {
            const all = this.database.settings.value().columnWidths;
            this.database.settings.update({ columnWidths: { ...all, [this.widthsKey()]: widths } });
        },
    };

    private widthsKey(): string {
        const { connection, database } = this.database.ref;
        return [connection, database, this.name().schema, this.name().name].join('/');
    }
}

/** One condition of a filter. Names and values are quoted only when they would be read as something else. */
export function condition(column: string, value: Cell): string {
    const name = /^[\p{L}\p{N}_$]+$/u.test(column) ? column : `"${column}"`;
    return value === null ? `${name} is null` : `${name} = ${filterValue(value)}`;
}

function filterValue(value: string): string {
    return /^[\w.@:-]+$/.test(value) ? value : `'${value.replaceAll("'", "''")}'`;
}

function columnsWhere<T>(columns: readonly T[], test: (column: T) => boolean): ReadonlySet<number> {
    return new Set(columns.flatMap((column, i) => (test(column) ? [i] : [])));
}
