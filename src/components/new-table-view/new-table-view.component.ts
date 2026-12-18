import { ChangeDetectionStrategy, Component, computed, ElementRef, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { commands, type SchemaChange } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { displayName } from '@/models/names';
import type { NewTableTab } from '@/models/object-tabs';
import { COLUMN_TYPES } from '@/models/types';
import { call, messageOf } from '@/services/backend';
import { FocusService } from '@/services/focus.service';
import { AutofocusDirective } from '@/ui-utils/autofocus/autofocus.directive';
import { ToastService } from '@/ui-utils/toast/toast.service';

interface DraftColumn {
    id: number;
    name: string;
    typeName: string;
    nullable: boolean;
    defaultValue: string;
    primary: boolean;
    /** Key of the table it points to, or empty. */
    target: string;
}

const PREVIEW_DELAY = 150;

/** A table put together column by column. Enter moves on and adds another line at the end. */
@Component({
    selector: 'sdb-new-table-view',
    templateUrl: './new-table-view.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [AutofocusDirective, ConfirmSqlComponent, FormsModule],
    host: { class: 'block min-h-0 flex-1 overflow-auto', '(focusin)': 'onEntered()' },
})
export class NewTableViewComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly focus = inject(FocusService);
    private readonly toasts = inject(ToastService);
    public readonly tab = input.required<NewTableTab>();

    private nextId = 1;
    protected readonly name = signal('');
    protected readonly columns = signal<readonly DraftColumn[]>([
        { ...this.emptyColumn(), name: 'id', typeName: 'bigint', nullable: false, primary: true },
        this.emptyColumn(),
    ]);
    protected readonly statements = signal<string[] | undefined>([]);
    protected readonly busy = signal(false);
    protected readonly error = signal<string | undefined>(undefined);

    protected readonly database = computed(() => this.tab().database);
    protected readonly types = computed(() => COLUMN_TYPES[this.database().dialect]);
    protected readonly targets = computed(() => {
        const catalog = this.database().catalog();
        return (catalog?.relations ?? [])
            .filter(r => r.kind === 'table' && r.rowKey.length === 1)
            .map(r => {
                const column = r.rowKey[0];
                const typeName = r.columns.find(c => c.name === column)?.typeName ?? '';
                return {
                    key: JSON.stringify(r.name),
                    label: displayName(r.name, catalog),
                    name: r.name,
                    column,
                    typeName,
                };
            });
    });
    protected readonly onEntered = this.focus.register(
        'main',
        () => this.host.querySelector('input')?.focus(),
        () => [
            { keys: 'Enter', label: 'next column' },
            { keys: 'Esc', label: 'to the sidebar' },
        ],
    );

    private readonly change = computed<SchemaChange | undefined>(() => {
        const schema = this.database().catalog()?.defaultSchema;
        const name = this.name().trim();
        const columns = this.columns().filter(c => c.name.trim() || c.typeName.trim());
        if (!name || !columns.length || schema === undefined) return;
        return {
            kind: 'createTable',
            name: { schema, name },
            columns: columns.map(c => ({
                name: c.name.trim(),
                typeName: c.typeName.trim(),
                nullable: c.nullable && !c.primary,
                default: c.defaultValue.trim() || null,
            })),
            primaryKey: columns.filter(c => c.primary).map(c => c.name.trim()),
            foreignKeys: columns.flatMap(c => {
                const target = this.targets().find(t => t.key === c.target);
                if (!target) return [];
                const column = c.name.trim();
                return [
                    {
                        name: `${name}_${column}_fkey`,
                        columns: [column],
                        target: target.name,
                        targetColumns: [target.column],
                        onDelete: 'no action',
                    },
                ];
            }),
        };
    });

    constructor() {
        this.focus.focus('main');
        effect(onCleanup => {
            const change = this.change();
            this.error.set(undefined);
            if (!change) return this.statements.set([]);
            const timer = setTimeout(() => this.preview(change), PREVIEW_DELAY);
            onCleanup(() => clearTimeout(timer));
        });
    }

    protected update(id: number, change: Partial<DraftColumn>) {
        this.columns.update(all => all.map(c => (c.id === id ? { ...c, ...change } : c)));
    }

    /** A column that points somewhere needs the type of what it points to. */
    protected pointTo(column: DraftColumn, key: string) {
        const typeName = column.typeName || (this.targets().find(t => t.key === key)?.typeName ?? '');
        this.update(column.id, { target: key, typeName });
    }

    protected add() {
        this.columns.update(all => [...all, this.emptyColumn()]);
    }

    protected remove(id: number) {
        this.columns.update(all => all.filter(c => c.id !== id));
    }

    protected onEnter(event: Event, index: number) {
        event.preventDefault();
        if (index === this.columns().length - 1) return this.add();
        this.host.querySelectorAll<HTMLInputElement>('[data-column-name]')[index + 1]?.focus();
    }

    protected cancel() {
        this.focus.focus('sidebar');
    }

    protected async create() {
        const change = this.change();
        if (change?.kind !== 'createTable' || this.busy()) return;
        this.busy.set(true);
        this.error.set(undefined);
        try {
            const database = this.database();
            await database.applySchemaChange(change);
            database.close(this.tab());
            database.openTable(change.name);
            this.toasts.toast('alert-success', `Created ${change.name.name}`);
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.busy.set(false);
        }
    }

    private async preview(change: SchemaChange) {
        try {
            const statements = await call(commands.previewSchemaChange(this.database().ref, change));
            if (change === this.change()) this.statements.set(statements);
        } catch (error) {
            if (change !== this.change()) return;
            this.statements.set([]);
            this.error.set(messageOf(error));
        }
    }

    private emptyColumn(): DraftColumn {
        return {
            id: this.nextId++,
            name: '',
            typeName: '',
            nullable: true,
            defaultValue: '',
            primary: false,
            target: '',
        };
    }
}
