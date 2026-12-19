import {
    afterNextRender,
    booleanAttribute,
    ChangeDetectionStrategy,
    Component,
    computed,
    DestroyRef,
    ElementRef,
    effect,
    inject,
    input,
    output,
    signal,
    untracked,
    viewChild,
} from '@angular/core';
import type { ResultColumn } from '@tauri-bindings';
import { type CellEdit, CellEditorComponent } from '@/components/cell-editor/cell-editor.component';
import { RowDetailComponent } from '@/components/row-detail/row-detail.component';
import { choicesOf, parseCell } from '@/models/cell-value';
import type { GridCursor, GridData, GridRow, RowLink } from '@/models/grid';
import { ClipboardService } from '@/services/clipboard.service';
import { type Command, CommandService, keysOf } from '@/services/command.service';
import { ROW_HEIGHTS, SettingsService } from '@/services/settings.service';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';
import { ResizeHandleComponent } from '@/ui-utils/resize-handle/resize-handle.component';
import { ToastService } from '@/ui-utils/toast/toast.service';
import { fittingWidth, MIN_WIDTH, startingWidths } from './column-widths';
import { topOf, windowAt } from './row-window';

const HEADER_HEIGHT = 32;
/** Longer values are cut on screen; the whole one is in the row detail. */
const SHOWN_CHARACTERS = 300;
/** Asks for more rows this many before the end. */
const LOAD_AHEAD = 40;

/** Rows and columns with a cursor. Only rows on screen are in the page, so any number can be loaded. */
@Component({
    selector: 'sdb-data-grid',
    templateUrl: './data-grid.component.html',
    styleUrl: './data-grid.component.css',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CellEditorComponent, ResizeHandleComponent, RowDetailComponent, ShortcutPipe],
    host: {
        class: 'block min-h-0 min-w-0 flex-1 overflow-auto outline-none',
        tabindex: '0',
        role: 'grid',
        'aria-label': 'Rows',
        '(scroll)': 'onScroll()',
        '(keydown)': 'onKeydown($event)',
        '[style.--row.px]': 'rowHeight()',
    },
})
export class DataGridComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly commands = inject(CommandService);
    private readonly clipboard = inject(ClipboardService);
    private readonly toasts = inject(ToastService);
    protected readonly settings = inject(SettingsService);

    /** What the rows belong to. */
    public readonly title = input.required<string>();
    public readonly data = input.required<GridData>();
    public readonly cursor = input.required<GridCursor>();
    public readonly followed = output<RowLink>();
    /** The cursor was moved past the first column or the first row. */
    public readonly leftEdge = output<void>();
    public readonly topEdge = output<void>();
    /** Results cannot be edited, so the keys for that go back to the query instead. */
    public readonly isResult = input(false, { transform: booleanAttribute });
    public readonly queryWanted = output<void>();

    private readonly editor = viewChild(CellEditorComponent);
    private readonly detail = viewChild(RowDetailComponent);

    /** The cell being edited. Leaving it with the cursor closes the editor. */
    private readonly editedCell = signal<{ row: number; column: number } | undefined>(undefined);
    protected readonly editing = computed(() => {
        const edited = this.editedCell();
        return !!edited && edited.row === this.cursor().row() && edited.column === this.cursor().column();
    });
    private readonly scrollTop = signal(0);
    private readonly viewport = signal({ width: 0, height: 0 });
    private readonly detailHeight = signal(0);

    protected readonly viewportWidth = computed(() => this.viewport().width);
    protected readonly rowHeight = computed(() => ROW_HEIGHTS[this.settings.value().rowHeight]);
    private readonly layout = computed(() => ({
        rowHeight: this.rowHeight(),
        rowCount: this.data().rowCount(),
        panelRow: this.cursor().detailOpen() ? this.cursor().row() : undefined,
        panelHeight: this.detailHeight(),
    }));
    protected readonly window = computed(() => windowAt(this.scrollTop(), this.viewport().height, this.layout()), {
        equal: (a, b) => a.first === b.first && a.last === b.last && a.above === b.above && a.below === b.below,
    });
    protected readonly rows = computed(() => {
        const { first, last } = this.window();
        return Array.from({ length: last - first }, (_, i) => ({ index: first + i, row: this.data().row(first + i) }));
    });

    private readonly starting = computed(() => {
        const data = this.data();
        data.columns();
        return untracked(() => startingWidths(data));
    });
    protected readonly widths = computed(() => {
        const set = this.data().widths?.get() ?? {};
        return this.data()
            .columns()
            .map((column, i) => set[column.name] ?? this.starting()[i]);
    });
    protected readonly totalWidth = computed(() => this.widths().reduce((sum, width) => sum + width, 0));

    constructor() {
        const observer = new ResizeObserver(() =>
            this.viewport.set({ width: this.host.clientWidth, height: this.host.clientHeight }),
        );
        observer.observe(this.host);
        inject(DestroyRef).onDestroy(() => observer.disconnect());
        this.commands.provide(() => this.ownCommands());
        afterNextRender(() => this.reveal());

        effect(() => {
            const data = this.data();
            if (this.window().last >= data.rowCount() - LOAD_AHEAD) untracked(() => data.loadMore?.());
        });
        // The cursor also moves from outside, such as to a row just added.
        effect(() => {
            this.cursor().row();
            this.cursor().column();
            untracked(() => {
                if (!this.editing()) this.editedCell.set(undefined);
                this.reveal();
            });
        });
    }

    public focus() {
        this.host.focus({ preventScroll: true });
    }

    /** Opens the cell under the cursor, or says why it cannot be changed. */
    public edit() {
        const { row, column } = this.current();
        if (!row) return;
        const reason = this.data().readOnlyReason?.(row, column);
        if (reason) this.toasts.toast('alert-info', reason);
        else this.editedCell.set({ row: this.cursor().row(), column });
    }

    public setNull() {
        const { row, column } = this.current();
        if (!row) return;
        if (this.editing()) this.cancelEdit();
        const definition = this.data().definitionOf?.(column);
        const reason =
            this.data().readOnlyReason?.(row, column) ??
            (definition?.nullable ? undefined : `${definition?.name} cannot be NULL`);
        if (reason) this.toasts.toast('alert-info', reason);
        else this.data().setCell?.(row, column, null);
    }

    public copy() {
        const { first, last } = this.cursor().range();
        const { row, column } = this.current();
        if (!row) return;
        if (first === last) {
            this.clipboard.copy(row.cells[column] ?? '');
            return;
        }
        const lines = Array.from({ length: last - first + 1 }, (_, i) =>
            this.data()
                .row(first + i)
                .cells.map(c => pasteable(c ?? ''))
                .join('\t'),
        );
        this.clipboard.copy(lines.join('\n'), `Copied ${lines.length} rows`);
    }

    public follow() {
        const { row, column } = this.current();
        const link = row && this.data().link?.(row, column);
        if (link) this.followed.emit(link);
    }

    // Optional methods are called from here: a template would call them without `this`.
    protected sortOf(column: number) {
        return this.data().sortOf?.(column);
    }

    protected isLink(column: number): boolean {
        return this.data().isLink?.(column) ?? false;
    }

    protected choices(column: number): readonly string[] {
        const definition = this.data().definitionOf?.(column);
        return definition ? choicesOf(definition) : [];
    }

    protected shown(cell: string | null): string {
        return cell === null ? this.settings.value().nullText : cell.slice(0, SHOWN_CHARACTERS);
    }

    protected isSelected(index: number): boolean {
        const { first, last } = this.cursor().range();
        return this.cursor().anchor() !== undefined && index >= first && index <= last;
    }

    protected onDetailResized(height: number) {
        this.detailHeight.set(height);
        this.reveal();
    }

    protected sort(column: number) {
        this.data().toggleSort?.(column);
        this.focus();
    }

    protected resize(column: ResultColumn, width: number) {
        const { widths } = this.data();
        widths?.set({ ...widths.get(), [column.name]: width });
    }

    protected fit(index: number, column: ResultColumn) {
        this.resize(column, fittingWidth(this.data(), index));
    }

    protected onCellClick(event: MouseEvent, row: number, column: number) {
        if (this.editing() && row === this.cursor().row() && column === this.cursor().column()) return;
        this.cursor().moveTo(row, column, this.data(), event.shiftKey);
        this.focus();
        if (event.metaKey || event.ctrlKey) this.follow();
    }

    protected openLink(event: MouseEvent, row: number, column: number) {
        event.stopPropagation();
        this.cursor().moveTo(row, column, this.data());
        this.follow();
    }

    protected finishEdit({ text, move, left }: CellEdit) {
        const { row, column } = this.current();
        const definition = this.data().definitionOf?.(column);
        if (!row || !definition) return;
        const parsed = parseCell(text, row.cells[column], definition);
        if ('error' in parsed) {
            this.toasts.toast('alert-error', parsed.error);
            if (left) this.editedCell.set(undefined);
            else this.editor()?.resume();
            return;
        }
        this.editedCell.set(undefined);
        if (parsed.value !== row.cells[column]) this.data().setCell?.(row, column, parsed.value);
        if (left) return;
        this.focus();
        if (!move) return;
        this.cursor().moveTo(this.cursor().row(), column + move, this.data());
        if (this.cursor().column() !== column) this.edit();
    }

    protected cancelEdit() {
        this.editedCell.set(undefined);
        this.focus();
    }

    protected onScroll() {
        this.scrollTop.set(this.host.scrollTop);
        const { first, last } = this.window();
        const row = this.cursor().row();
        // A field about to leave the page keeps what was typed into it.
        const active = document.activeElement;
        if ((row < first || row >= last) && active !== this.host && this.host.contains(active)) this.focus();
    }

    protected onKeydown(event: KeyboardEvent) {
        if (event.target !== this.host) return;
        const isEdit = ['Enter', 'F2'].includes(keysOf(event)) || this.commands.is(event, 'edit');
        if (this.isResult() && isEdit) {
            event.preventDefault();
            this.queryWanted.emit();
            return;
        }
        if (!this.data().rowCount()) return;
        if (this.runKey(event)) event.preventDefault();
    }

    private runKey(event: KeyboardEvent): boolean {
        const cursor = this.cursor();
        const [row, column] = [cursor.row(), cursor.column()];
        const direction = this.commands.direction(event);
        if (direction) {
            if (direction.columns === -1 && column === 0) this.leftEdge.emit();
            else if (direction.rows === -1 && row === 0 && !event.shiftKey) this.topEdge.emit();
            else
                cursor.moveTo(
                    row + direction.rows,
                    column + direction.columns,
                    this.data(),
                    event.shiftKey && direction.rows !== 0,
                );
            return true;
        }
        const keys = keysOf(event);
        if (keys === 'Tab' || keys === 'shift+Tab') return this.step(keys === 'Tab' ? 1 : -1);
        const action = {
            Enter: () => this.editHere(),
            F2: () => this.editHere(),
            'mod+c': () => this.copy(),
            'mod+a': () => cursor.selectAll(this.data()),
        }[keys];
        action?.();
        return !!action;
    }

    private ownCommands(): Command[] {
        const data = this.data();
        const cursor = this.cursor();
        if (!data.rowCount()) return [];
        const column = cursor.column();
        const name = data.columns()[column]?.name;
        const { first, last } = cursor.range();
        const shared = { group: this.title(), quiet: true, action: true };
        const commands: Command[] = [
            {
                ...shared,
                title: cursor.detailOpen() ? 'Close row detail' : 'Row detail',
                shortcut: 'rowDetail',
                keywords: 'show whole value',
                run: () => cursor.detailOpen.update(open => !open),
            },
            {
                ...shared,
                title: last > first ? `Copy ${last - first + 1} rows` : `Copy ${name}`,
                shortcut: 'copy',
                keywords: 'cell value clipboard',
                run: () => this.copy(),
            },
        ];
        if (data.isLink?.(column))
            commands.push({
                ...shared,
                title: 'Open linked row',
                shortcut: 'openLink',
                keywords: 'follow foreign key',
                run: () => this.follow(),
            });
        if (data.toggleSort)
            commands.push({
                ...shared,
                title: `Sort by ${name}`,
                shortcut: 'sortColumn',
                keywords: 'order',
                run: () => this.sort(column),
            });
        if (data.setCell)
            commands.push({
                ...shared,
                title: `Set ${name} to NULL`,
                shortcut: 'setNull',
                keywords: 'empty clear',
                run: () => this.setNull(),
            });
        return commands;
    }

    /** With the detail open, editing happens there. */
    private editHere() {
        if (this.cursor().detailOpen()) this.detail()?.focusField(this.cursor().column());
        else this.edit();
    }

    /** To the next cell, wrapping to the next row. At the ends the browser moves the focus on. */
    private step(by: 1 | -1): boolean {
        const cursor = this.cursor();
        const columns = this.data().columns().length;
        const target = cursor.row() * columns + cursor.column() + by;
        if (target < 0 || target >= this.data().rowCount() * columns) return false;
        cursor.moveTo(Math.floor(target / columns), target % columns, this.data());
        return true;
    }

    private current(): { row: GridRow | undefined; column: number } {
        const index = this.cursor().row();
        return {
            row: index < this.data().rowCount() ? this.data().row(index) : undefined,
            column: this.cursor().column(),
        };
    }

    /** Scrolls just enough to show the cursor, with the open detail when it fits. */
    private reveal() {
        const { host } = this;
        const layout = this.layout();
        const row = this.cursor().row();
        if (!host.clientHeight || !layout.rowCount) return;
        const top = topOf(row, layout);
        const visible = host.clientHeight - HEADER_HEIGHT;
        const height = layout.rowHeight + (layout.panelRow === row ? layout.panelHeight : 0);
        if (top < host.scrollTop || height > visible) host.scrollTop = top;
        else if (top + height > host.scrollTop + visible) host.scrollTop = top + height - visible;

        const widths = this.widths();
        const column = this.cursor().column();
        const left = widths.slice(0, column).reduce((sum, width) => sum + width, 0);
        if (left < host.scrollLeft) host.scrollLeft = left;
        else if (left + widths[column] > host.scrollLeft + host.clientWidth)
            host.scrollLeft = left + widths[column] - host.clientWidth;
        this.scrollTop.set(host.scrollTop);
    }

    protected readonly MIN_WIDTH = MIN_WIDTH;
}

/** Spreadsheets split cells at tabs and line ends, unless they are in quotes. */
function pasteable(cell: string): string {
    return /[\t\r\n"]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}
