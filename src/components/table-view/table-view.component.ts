import {
    ChangeDetectionStrategy,
    Component,
    computed,
    ElementRef,
    effect,
    inject,
    input,
    viewChild,
} from '@angular/core';
import { DataGridComponent } from '@/components/data-grid/data-grid.component';
import { DefinitionViewComponent } from '@/components/definition-view/definition-view.component';
import { StructureViewComponent } from '@/components/structure-view/structure-view.component';
import type { RowLink } from '@/models/grid';
import type { TableTab } from '@/models/table-tab';
import { CommandService } from '@/services/command.service';
import { FocusService, type Hint } from '@/services/focus.service';

/** Rows of a table or a view, with the filter above them. The other side shows the structure. */
@Component({
    selector: 'sdb-table-view',
    templateUrl: './table-view.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [DataGridComponent, DefinitionViewComponent, StructureViewComponent],
    host: { class: 'flex min-h-0 flex-1 flex-col outline-none', tabindex: '-1' },
})
export class TableViewComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly commands = inject(CommandService);
    protected readonly focus = inject(FocusService);
    public readonly tab = input.required<TableTab>();

    private readonly grid = viewChild(DataGridComponent);
    private readonly filterField = viewChild<ElementRef<HTMLInputElement>>('filterField');

    protected readonly filterShown = computed(() => this.tab().filterOpen() || !!this.tab().filter());
    protected readonly onGridEntered = this.focus.register(
        'main',
        () => (this.grid() ? this.grid()?.focus() : this.host.focus()),
        () => this.hints(),
    );
    protected readonly onFilterEntered = this.focus.register(
        'editor',
        () => {
            this.filterField()?.nativeElement.focus();
            this.filterField()?.nativeElement.select();
        },
        () => [
            { keys: 'Enter', label: 'to rows' },
            { keys: 'Esc', label: 'clear' },
        ],
    );

    constructor() {
        this.focus.focus('main');
        // Until the first rows arrive there is no grid, so the view holds the focus for it.
        effect(() => {
            const grid = this.grid();
            if (grid && document.activeElement === this.host) grid.focus();
        });
    }

    protected follow({ relation, filter }: RowLink) {
        const tab = this.tab();
        tab.database.openTable(relation, { filter, from: tab });
    }

    protected toFilter() {
        if (this.filterShown()) this.focus.focus('editor');
    }

    protected onFilterKeydown(event: KeyboardEvent) {
        if (!['Enter', 'ArrowDown', 'Escape'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const tab = this.tab();
        if (event.key === 'Escape') tab.setFilter('');
        else tab.filterOpen.set(false);
        this.focus.focus('main');
    }

    private hints(): Hint[] {
        const tab = this.tab();
        if (!tab.rowCount()) return [{ keys: this.commands.shown('filter'), label: 'filter' }];
        const hints: Hint[] = [];
        if (tab.isTable()) hints.push({ keys: 'Enter', label: 'edit' });
        if (tab.isLink(tab.cursor.column()))
            hints.push({ keys: this.commands.shown('openLink'), label: 'open linked row' });
        hints.push(
            { keys: this.commands.shown('rowDetail'), label: tab.cursor.detailOpen() ? 'close detail' : 'row detail' },
            { keys: this.commands.shown('filter'), label: 'filter' },
        );
        if (tab.isTable()) hints.push({ keys: this.commands.shown('addRow'), label: 'add row' });
        return hints;
    }
}
