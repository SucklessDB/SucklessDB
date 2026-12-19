import {
    ChangeDetectionStrategy,
    Component,
    computed,
    type ElementRef,
    inject,
    input,
    signal,
    viewChild,
} from '@angular/core';
import type { ObjectName } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { SqlCodeComponent } from '@/components/sql-code/sql-code.component';
import { SqlEditorComponent } from '@/components/sql-editor/sql-editor.component';
import { displayName, sameName } from '@/models/names';
import type { DefinitionTab } from '@/models/object-tabs';
import { ClipboardService } from '@/services/clipboard.service';
import { type Command, CommandService } from '@/services/command.service';
import { FocusService } from '@/services/focus.service';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';
import { ToastService } from '@/ui-utils/toast/toast.service';

interface Link {
    relationship: string;
    label: string;
    open: () => void;
}

/** SQL of a view, function, procedure or trigger: to read, and to change. */
@Component({
    selector: 'sdb-definition-view',
    templateUrl: './definition-view.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ConfirmSqlComponent, ShortcutPipe, SqlCodeComponent, SqlEditorComponent],
    host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class DefinitionViewComponent {
    private readonly clipboard = inject(ClipboardService);
    private readonly commandService = inject(CommandService);
    private readonly focus = inject(FocusService);
    private readonly toasts = inject(ToastService);
    public readonly tab = input.required<DefinitionTab>();

    private readonly editor = viewChild(SqlEditorComponent);
    private readonly code = viewChild<ElementRef<HTMLElement>>('code');

    protected readonly asking = signal(false);
    protected readonly askingSql = computed(() => [this.tab().draft() ?? '']);
    protected readonly onEntered = this.focus.register(
        'main',
        () => (this.editor() ? this.editor()?.focus() : this.code()?.nativeElement.focus()),
        () =>
            this.tab().draft() === undefined
                ? [
                      { keys: this.commandService.shown('edit'), label: 'edit' },
                      { keys: this.commandService.shown('copy'), label: 'copy' },
                  ]
                : [{ keys: 'Esc', label: 'cancel' }],
    );

    /** What this one calls or is used by. */
    protected readonly links = computed<Link[]>(() => {
        const { database, object } = this.tab();
        const catalog = database.catalog();
        if (!catalog || !object) return [];
        if (object.kind === 'trigger') {
            const called = catalog.triggers.find(
                t => t.name === object.name && sameName(t.table, object.table),
            )?.function;
            return [...(called ? [this.functionLink(called)] : []), this.tableLink(object.table)];
        }
        if (object.kind !== 'routine') return [];
        return catalog.triggers
            .filter(t => t.function && sameName(t.function, object.name))
            .map(({ name, table }) => ({
                relationship: 'used by',
                label: name,
                open: () => database.openDefinition({ kind: 'trigger', name, table }, name),
            }));
    });

    constructor() {
        this.focus.focus('main');
        this.commandService.provide(() => this.commands());
    }

    protected async save() {
        if (this.tab().database.confirmName() && !this.asking()) return this.asking.set(true);
        const name = this.tab().title();
        if (await this.tab().save())
            this.toasts.toast('alert-success', this.tab().object ? `Saved ${name}` : 'Created');
        this.asking.set(false);
        this.focus.focus('main');
    }

    protected edit() {
        this.tab().edit();
        this.focus.focus('main');
    }

    protected cancel() {
        this.asking.set(false);
        this.tab().cancel();
        this.focus.focus('main');
    }

    private functionLink(name: ObjectName): Link {
        const { database } = this.tab();
        const label = displayName(name, database.catalog());
        const routine = database.catalog()?.routines.find(r => sameName(r.name, name));
        return {
            relationship: 'calls',
            label,
            open: () =>
                routine &&
                database.openDefinition(
                    { kind: 'routine', name, routine: routine.kind, arguments: routine.arguments },
                    label,
                ),
        };
    }

    private tableLink(name: ObjectName): Link {
        const { database } = this.tab();
        return {
            relationship: 'on',
            label: displayName(name, database.catalog()),
            open: () => database.openTable(name),
        };
    }

    private commands(): Command[] {
        const tab = this.tab();
        const group = tab.title();
        if (tab.draft() !== undefined) {
            return [
                {
                    title: `Save ${group}`,
                    group,
                    shortcut: ['save', 'runQuery'],
                    keywords: 'create apply',
                    action: true,
                    run: () => this.save(),
                },
            ];
        }
        const sql = tab.sql();
        if (!sql) return [];
        return [
            {
                title: 'Edit definition',
                group,
                shortcut: 'edit',
                keywords: 'change alter source',
                action: true,
                run: () => this.edit(),
            },
            {
                title: 'Copy definition',
                group,
                shortcut: 'copy',
                keywords: 'sql source',
                action: true,
                run: () => this.clipboard.copy(sql),
            },
        ];
    }
}
