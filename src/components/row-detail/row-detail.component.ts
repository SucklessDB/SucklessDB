import {
    ChangeDetectionStrategy,
    Component,
    computed,
    DestroyRef,
    ElementRef,
    inject,
    input,
    output,
} from '@angular/core';
import { choicesOf, parseCell } from '@/models/cell-value';
import type { GridData, GridRow, RowLink } from '@/models/grid';
import { SettingsService } from '@/services/settings.service';
import { ToastService } from '@/ui-utils/toast/toast.service';

type Field = HTMLTextAreaElement | HTMLSelectElement;

/** Characters that fit on a line of the narrowest field. */
const LINE_LENGTH = 24;

/** A whole row under its line in the grid: every value in full, and where it leads. */
@Component({
    selector: 'sdb-row-detail',
    templateUrl: './row-detail.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'sticky left-0 block font-sans', '(keydown)': 'onKeydown($event)' },
})
export class RowDetailComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly toasts = inject(ToastService);
    protected readonly settings = inject(SettingsService);

    public readonly data = input.required<GridData>();
    public readonly row = input.required<GridRow>();
    public readonly resized = output<number>();
    public readonly followed = output<RowLink>();
    public readonly closed = output<void>();

    protected readonly fields = computed(() => {
        const [data, row] = [this.data(), this.row()];
        return data.columns().map((column, i) => {
            const definition = data.definitionOf?.(i);
            const readOnly = data.readOnlyReason?.(row, i);
            return {
                name: column.name,
                value: row.cells[i],
                changed: row.changed.has(i),
                unset: row.unset.has(i),
                readOnly,
                choices: definition && !readOnly ? choicesOf(definition) : [],
                link: data.link?.(row, i),
            };
        });
    });
    protected readonly incoming = computed(() => this.data().incoming?.(this.row()) ?? []);

    constructor() {
        const observer = new ResizeObserver(() => this.resized.emit(this.host.offsetHeight));
        observer.observe(this.host);
        inject(DestroyRef).onDestroy(() => observer.disconnect());
    }

    public focusField(column: number) {
        const field = this.allFields()[column];
        field?.focus();
        if (field instanceof HTMLTextAreaElement) field.select();
    }

    protected rows(value: string | null): number {
        const lines = (value ?? '').split('\n').map(line => Math.max(1, Math.ceil(line.length / LINE_LENGTH)));
        return Math.min(
            8,
            lines.reduce((sum, count) => sum + count, 0),
        );
    }

    protected commit(field: Field, column: number) {
        const definition = this.data().definitionOf?.(column);
        const current = this.row().cells[column];
        if (!definition) return;
        const parsed = parseCell(field.value, current, definition);
        if ('error' in parsed) {
            this.toasts.toast('alert-error', parsed.error);
            field.value = current ?? '';
        } else if (parsed.value !== current) {
            this.data().setCell?.(this.row(), column, parsed.value);
        }
    }

    protected onKeydown(event: KeyboardEvent) {
        const field = event.target as Field;
        const column = this.allFields().indexOf(field);
        if (column < 0 || event.metaKey || event.ctrlKey) return;
        const isText = field instanceof HTMLTextAreaElement;
        const isMultiline = isText && field.value.includes('\n');
        if (event.key === 'Escape') {
            field.value = this.row().cells[column] ?? '';
            this.closed.emit();
        } else if (event.key === 'Enter' && !event.shiftKey) this.closed.emit();
        else if (event.key === 'ArrowDown' && isText && !isMultiline) this.focusField(column + 1);
        else if (event.key === 'ArrowUp' && isText && !isMultiline) this.focusField(column - 1);
        else return;
        event.preventDefault();
        event.stopPropagation();
    }

    private allFields(): Field[] {
        return [...this.host.querySelectorAll<Field>('textarea, select')];
    }
}
