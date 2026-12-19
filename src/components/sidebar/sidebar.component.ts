import {
    afterRenderEffect,
    ChangeDetectionStrategy,
    Component,
    computed,
    type ElementRef,
    inject,
    linkedSignal,
    viewChild,
} from '@angular/core';
import type { ObjectRef } from '@tauri-bindings';
import { LogoComponent } from '@/components/logo/logo.component';
import { sameName } from '@/models/names';
import type { Tab } from '@/models/open-database';
import { CommandService, keysOf } from '@/services/command.service';
import { FocusService, type Hint } from '@/services/focus.service';
import { SettingsService } from '@/services/settings.service';
import { WorkspaceService } from '@/services/workspace.service';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';
import { type ItemRow, type SectionKey, type SidebarRow, sidebarRows } from './sidebar-rows';

/** Databases of the server and everything in the open one. */
@Component({
    selector: 'sdb-sidebar',
    templateUrl: './sidebar.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [KeysPipe, LogoComponent, ShortcutPipe],
    host: { class: 'flex min-h-0 min-w-0 flex-col border-r border-base-content/10 bg-base-200' },
})
export class SidebarComponent {
    protected readonly commands = inject(CommandService);
    private readonly settings = inject(SettingsService);
    private readonly focus = inject(FocusService);
    protected readonly workspace = inject(WorkspaceService);
    private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

    protected readonly config = computed(() => this.workspace.session()?.connection.config);
    protected readonly databaseName = computed(() => this.workspace.database()?.name ?? 'No database open');
    protected readonly rows = computed<SidebarRow[]>(() => {
        const session = this.workspace.session();
        return session ? sidebarRows(session, this.workspace.database(), this.settings.value().sections) : [];
    });
    /** Moves to what is on screen whenever another tab or database is opened. */
    protected readonly selected = linkedSignal<{ database: unknown; place: unknown; rows: SidebarRow[] }, number>({
        source: () => ({
            database: this.workspace.database(),
            place: this.workspace.database()?.activeId() ?? this.workspace.database(),
            rows: this.rows(),
        }),
        computation: ({ database, place, rows }, previous) => {
            // Closing the last tab stays where it was.
            const isSame =
                previous?.source.place === place || (place === database && previous?.source.database === database);
            if (previous && isSame && previous.source.rows.length > 0) {
                return Math.max(0, Math.min(previous.value, rows.length - 1));
            }
            const active = rows.findIndex(row => this.isActive(row));
            const firstTable = rows.findIndex(
                row => row.kind === 'item' && (row.section === 'table' || !this.workspace.database()),
            );
            return Math.max(0, active >= 0 ? active : firstTable);
        },
    });
    protected readonly onEntered = this.focus.register(
        'sidebar',
        () => this.list().nativeElement.focus({ preventScroll: true }),
        () => this.hints(),
    );

    constructor() {
        afterRenderEffect(() => {
            this.selected();
            this.list().nativeElement.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
        });
    }

    protected isActive(row: SidebarRow): boolean {
        if (row.kind === 'section') return false;
        const database = this.workspace.database();
        if (row.section === 'database') return row.name === database?.name;
        return !!row.object && shows(database?.active(), row.object);
    }

    protected onClick(event: MouseEvent, index: number, row: SidebarRow) {
        this.selected.set(index);
        if (row.kind === 'section') this.toggle(row.section, !row.open);
        else this.open(row, event.metaKey || event.ctrlKey);
    }

    protected onMiddleClick(event: MouseEvent, row: SidebarRow) {
        if (event.button !== 1 || row.kind === 'section') return;
        event.preventDefault();
        this.open(row, true);
    }

    protected open(row: ItemRow, newTab: boolean) {
        const database = this.workspace.database();
        if (row.section === 'database') this.workspace.openDatabase(row.name);
        else if (!row.object || !database) return;
        else if (row.object.kind === 'table' || row.object.kind === 'view')
            database.openTable(row.object.name, { fresh: newTab });
        else database.openDefinition(row.object, row.name);
        if (row.section !== 'database') this.focus.focus('main');
    }

    protected create(section: SectionKey) {
        const database = this.workspace.database();
        if (section === 'table') database?.openNewTable();
        else if (section !== 'database') database?.openNewObject(section);
    }

    protected edit(row: ItemRow) {
        const database = this.workspace.database();
        const { object } = row;
        if (!object || !database) return;
        if (object.kind === 'table' || object.kind === 'view') database.openTable(object.name, { view: 'structure' });
        else database.openDefinition(object, row.name);
        this.focus.focus('main');
    }

    protected onKeydown(event: KeyboardEvent) {
        if (this.runKey(event)) event.preventDefault();
    }

    private runKey(event: KeyboardEvent): boolean {
        const row = this.rows()[this.selected()];
        if (!row) return false;
        const direction = this.commands.direction(event);
        if (direction?.columns === 1) {
            if (row.kind === 'section' && !row.open) this.toggle(row.section, true);
            else this.focus.focus('main');
            return true;
        }
        if (direction?.columns === -1) {
            this.toggle(row.section, false);
            return true;
        }
        if (direction) {
            const step = direction.rows || direction.columns;
            this.selected.update(at => Math.max(0, Math.min(at + step, this.rows().length - 1)));
            return true;
        }
        const keys = keysOf(event);
        const isObject = row.kind === 'item' && !!row.object;
        if (keys === 'Enter' && row.kind === 'section') this.toggle(row.section, !row.open);
        else if ((keys === 'Enter' || keys === 'mod+Enter') && row.kind === 'item') this.open(row, keys !== 'Enter');
        else if (this.commands.is(event, 'new') && row.section !== 'database') this.create(row.section);
        else if (this.commands.is(event, 'edit') && isObject) this.edit(row);
        else if (this.commands.is(event, 'delete') && isObject && row.object)
            this.workspace.database()?.drop(row.object);
        else return false;
        return true;
    }

    private toggle(section: SectionKey, open: boolean) {
        // Without an open database there is nothing else to show.
        if (section === 'database' && !this.workspace.database()) return;
        this.settings.update({ sections: { ...this.settings.value().sections, [section]: open } });
        this.selected.set(
            Math.max(
                0,
                this.rows().findIndex(r => r.kind === 'section' && r.section === section),
            ),
        );
    }

    private hints(): Hint[] {
        const row = this.rows()[this.selected()];
        const hints: Hint[] = [
            { keys: 'Enter', label: row?.kind === 'section' ? (row.open ? 'fold' : 'unfold') : 'open' },
        ];
        if (row && row.section !== 'database')
            hints.push({ keys: this.commands.shown('new'), label: `new ${row.section}` });
        if (row?.kind === 'item' && row.object)
            hints.push({
                keys: this.commands.shown('edit'),
                label: row.section === 'table' ? 'structure' : 'definition',
            });
        if (this.workspace.database()?.active()) hints.push({ keys: '→', label: 'to the tab' });
        return hints;
    }
}

function shows(tab: Tab | undefined, object: ObjectRef): boolean {
    if (tab?.kind === 'table')
        return (object.kind === 'table' || object.kind === 'view') && sameName(tab.name(), object.name);
    return tab?.kind === 'definition' && JSON.stringify(tab.object) === JSON.stringify(object);
}
