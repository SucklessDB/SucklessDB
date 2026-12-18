import {
    afterNextRender,
    ChangeDetectionStrategy,
    Component,
    type ElementRef,
    input,
    output,
    viewChild,
} from '@angular/core';
import type { Cell } from '@/models/pending-changes';

export interface CellEdit {
    text: string;
    /** Columns to move by afterwards. */
    move: -1 | 0 | 1;
    /** The focus went elsewhere, so the editor cannot stay open. */
    left: boolean;
}

/** The field that replaces a cell while it is edited. */
@Component({
    selector: 'sdb-cell-editor',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'absolute inset-x-0 top-0 z-10' },
    template: `
        @if (choices().length) {
            <select
                #field
                class="select select-sm w-full rounded-none bg-base-300 font-mono text-[13px]"
                aria-label="Edit value"
                (keydown)="onKeydown($event)"
                (change)="finish(0)"
                (blur)="finish(0, true)"
            >
                @if (value() === null) {
                    <option value="" selected></option>
                }
                @for (choice of choices(); track choice) {
                    <option [value]="choice" [selected]="choice === value()">{{ choice }}</option>
                }
            </select>
        } @else {
            <textarea
                #field
                class="block max-h-60 min-h-full w-full resize-none bg-base-300 px-3 font-mono text-[13px] whitespace-pre outline-2 -outline-offset-2 outline-primary"
                aria-label="Edit value"
                spellcheck="false"
                [style.line-height.px]="height()"
                [rows]="rows(field.value || value())"
                [value]="value() ?? ''"
                (keydown)="onKeydown($event)"
                (blur)="finish(0, true)"
            ></textarea>
        }
    `,
})
export class CellEditorComponent {
    public readonly value = input.required<Cell>();
    public readonly choices = input<readonly string[]>([]);
    public readonly height = input(30);
    public readonly finished = output<CellEdit>();
    public readonly cancelled = output<void>();

    private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement | HTMLSelectElement>>('field');
    private done = false;

    constructor() {
        afterNextRender(() => {
            const field = this.field().nativeElement;
            field.focus();
            if (field instanceof HTMLTextAreaElement) field.select();
        });
    }

    /** Called when the value was refused and the field stays open. */
    public resume() {
        this.done = false;
    }

    protected rows(text: string | null): number {
        return Math.min(8, (text ?? '').split('\n').length);
    }

    protected finish(move: CellEdit['move'], left = false) {
        if (this.done) return;
        this.done = true;
        this.finished.emit({ text: this.field().nativeElement.value, move, left });
    }

    protected onKeydown(event: KeyboardEvent) {
        // Saving and the palette work from here too; the value is kept when the focus leaves.
        if ((event.metaKey || event.ctrlKey) && event.key !== 'Enter') return;
        event.stopPropagation();
        if (event.key === 'Enter' && !event.shiftKey) this.finish(0);
        else if (event.key === 'Tab') this.finish(event.shiftKey ? -1 : 1);
        else if (event.key === 'Escape') {
            this.done = true;
            this.cancelled.emit();
        } else return;
        event.preventDefault();
    }
}
