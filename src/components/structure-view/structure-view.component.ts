import {
    afterRenderEffect,
    ChangeDetectionStrategy,
    Component,
    computed,
    ElementRef,
    inject,
    input,
    signal,
    viewChild,
} from '@angular/core';
import { SqlCodeComponent } from '@/components/sql-code/sql-code.component';
import { StructureFormComponent } from '@/components/structure-form/structure-form.component';
import type { TableTab } from '@/models/table-tab';
import { ClipboardService } from '@/services/clipboard.service';
import { type Command, CommandService, keysOf } from '@/services/command.service';
import { FocusService } from '@/services/focus.service';
import { ROW_HEIGHTS, SettingsService } from '@/services/settings.service';
import { PART_LABELS, type Part, type PartKind, partsOf } from './structure-parts';

/** Columns, indexes, keys and triggers of a table. Each line opens into a form. */
@Component({
    selector: 'sdb-structure-view',
    templateUrl: './structure-view.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [SqlCodeComponent, StructureFormComponent],
    host: { class: 'block overflow-auto' },
})
export class StructureViewComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly clipboard = inject(ClipboardService);
    private readonly keyboard = inject(CommandService);
    private readonly focus = inject(FocusService);
    private readonly settings = inject(SettingsService);
    public readonly tab = input.required<TableTab>();

    private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
    protected readonly labels = PART_LABELS;
    protected readonly rowHeight = computed(() => ROW_HEIGHTS[this.settings.value().rowHeight]);
    protected readonly selected = signal(1);
    protected readonly opened = signal(false);
    protected readonly dropping = signal(false);

    protected readonly parts = computed<Part[]>(() => {
        const [relation, catalog] = [this.tab().relation(), this.tab().database.catalog()];
        return relation && catalog ? partsOf(relation, catalog) : [];
    });
    protected readonly definition = computed(() => this.tab().definition().sql());
    protected readonly onEntered = this.focus.register(
        'main',
        () => this.list().nativeElement.focus({ preventScroll: true }),
        () =>
            this.opened()
                ? []
                : [
                      { keys: 'Enter', label: 'edit' },
                      { keys: this.keyboard.shown('new'), label: 'new' },
                      { keys: this.keyboard.shown('delete'), label: 'drop' },
                      { keys: this.keyboard.shown('toggleStructure'), label: 'data' },
                  ],
    );

    constructor() {
        this.focus.focus('main');
        this.keyboard.provide(() => this.commands());
        afterRenderEffect(() => {
            this.selected();
            this.host.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
        });
    }

    protected onClick(index: number, part: Part) {
        this.close();
        this.selected.set(index);
        if (!part.name || part.kind === 'trigger') this.open();
    }

    protected open(dropping = false) {
        const part = this.parts()[this.selected()];
        const { database } = this.tab();
        if (!part) return;
        if (part.kind === 'trigger') {
            if (!part.name) database.openNewObject('trigger');
            else if (dropping) database.drop(this.trigger(part.name));
            else database.openDefinition(this.trigger(part.name), part.name);
            return;
        }
        if (part.kind === 'table' && dropping) return database.drop({ kind: 'table', name: this.tab().name() });
        this.dropping.set(dropping);
        this.opened.set(true);
    }

    protected close() {
        if (!this.opened()) return;
        this.opened.set(false);
        this.focus.focus('main');
    }

    protected onKeydown(event: KeyboardEvent) {
        if (event.target === this.list().nativeElement && this.runKey(event)) event.preventDefault();
    }

    private runKey(event: KeyboardEvent): boolean {
        const direction = this.keyboard.direction(event);
        if (direction?.rows || Math.abs(direction?.columns ?? 0) > 1) {
            const step = direction?.rows || direction?.columns || 0;
            this.selected.update(at => Math.max(0, Math.min(at + step, this.parts().length - 1)));
            return true;
        }
        if (direction) {
            if (direction.columns < 0) this.focus.focus('sidebar');
            return true;
        }
        const part = this.parts()[this.selected()];
        const keys = keysOf(event);
        if (keys === 'Enter' || keys === 'F2' || this.keyboard.is(event, 'edit')) this.open();
        else if (this.keyboard.is(event, 'new')) this.add(part?.kind === 'table' ? 'column' : (part?.kind ?? 'column'));
        else if (this.keyboard.is(event, 'delete') && part?.name) this.open(true);
        else return false;
        return true;
    }

    private add(kind: PartKind) {
        this.close();
        this.selected.set(this.parts().findIndex(p => p.kind === kind && !p.name));
        this.open();
    }

    private trigger(name: string) {
        return { kind: 'trigger' as const, name, table: this.tab().name() };
    }

    private commands(): Command[] {
        const group = this.tab().title();
        const adding = (['column', 'index', 'foreignKey'] as const).map(
            (kind): Command => ({
                title: `Add ${PART_LABELS[kind]}`,
                group,
                keywords: 'new create structure',
                action: true,
                run: () => this.add(kind),
            }),
        );
        return [
            ...adding,
            { title: 'Rename table', group, quiet: true, action: true, run: () => this.rename() },
            {
                title: 'Copy DDL',
                group,
                shortcut: 'copy',
                keywords: 'create table schema',
                action: true,
                run: () => this.copyDefinition(),
            },
        ];
    }

    private rename() {
        this.close();
        this.selected.set(0);
        this.open();
    }

    private copyDefinition() {
        const sql = this.definition();
        if (sql) this.clipboard.copy(sql);
    }
}
