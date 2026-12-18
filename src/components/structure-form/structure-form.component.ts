import {
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    inject,
    input,
    linkedSignal,
    output,
    signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { commands, type SchemaChange } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { dropChange, isPrimary, PART_LABELS, type Part } from '@/components/structure-view/structure-parts';
import { displayName } from '@/models/names';
import type { TableTab } from '@/models/table-tab';
import { COLUMN_TYPES, ON_DELETE } from '@/models/types';
import { call, messageOf } from '@/services/backend';
import { AutofocusDirective } from '@/ui-utils/autofocus/autofocus.directive';
import { CheckboxComponent } from '@/ui-utils/checkbox/checkbox.component';
import { ToastService } from '@/ui-utils/toast/toast.service';

const PREVIEW_DELAY = 120;

/** Changes one part of a table. The SQL under the fields is what will run. */
@Component({
    selector: 'sdb-structure-form',
    templateUrl: './structure-form.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [AutofocusDirective, CheckboxComponent, ConfirmSqlComponent, FormsModule],
    host: { class: 'unroll font-sans' },
})
export class StructureFormComponent {
    private readonly toasts = inject(ToastService);

    public readonly tab = input.required<TableTab>();
    public readonly part = input.required<Part>();
    public readonly dropping = input(false);
    public readonly closed = output<void>();

    protected readonly types = computed(() => COLUMN_TYPES[this.database().dialect]);
    protected readonly onDeletes = ON_DELETE;
    protected readonly label = computed(() => PART_LABELS[this.part().kind]);

    protected readonly name = linkedSignal(() => this.part().name ?? '');
    protected readonly typeName = linkedSignal(() => this.part().column?.typeName ?? '');
    protected readonly defaultValue = linkedSignal(() => this.part().column?.default ?? '');
    protected readonly nullable = linkedSignal(() => this.part().column?.nullable ?? true);
    protected readonly columnList = linkedSignal(() => this.part().index?.columns.join(', ') ?? '');
    protected readonly unique = linkedSignal(() => this.part().index?.unique ?? false);
    protected readonly fromColumn = linkedSignal(() => this.freeColumns()[0] ?? '');
    protected readonly target = linkedSignal(() => this.targets()[0]?.key ?? '');
    protected readonly onDelete = signal<string>(ON_DELETE[0]);

    protected readonly statements = signal<string[] | undefined>(undefined);
    protected readonly busy = signal(false);
    protected readonly error = signal<string | undefined>(undefined);

    protected readonly database = computed(() => this.tab().database);
    protected readonly freeColumns = computed(() => {
        const relation = this.tab().relation();
        return (
            relation?.columns
                .map(c => c.name)
                .filter(name => !relation.foreignKeys.some(k => k.columns.includes(name))) ?? []
        );
    });
    /** Tables with a key a foreign key can point to. */
    protected readonly targets = computed(() => {
        const catalog = this.database().catalog();
        return (catalog?.relations ?? [])
            .filter(r => r.kind === 'table' && r.rowKey.length === 1)
            .map(r => ({
                key: JSON.stringify(r.name),
                label: displayName(r.name, catalog),
                name: r.name,
                column: r.rowKey[0],
            }));
    });
    /** Indexes and foreign keys cannot be altered, only dropped and added again. */
    protected readonly isFixed = computed(
        () => !!this.part().name && ['index', 'foreignKey'].includes(this.part().kind),
    );
    protected readonly isPrimaryColumn = computed(() => {
        const relation = this.tab().relation();
        return !!relation && isPrimary(relation, this.part().name ?? '');
    });
    protected readonly asksToDrop = linkedSignal(() => this.dropping() || this.isFixed());
    protected readonly action = computed(() => {
        if (this.asksToDrop()) return `Drop ${this.label()}`;
        return this.part().name ? 'Save' : `Add ${this.label()}`;
    });

    private readonly change = computed<SchemaChange | undefined>(() => {
        const [relation, part] = [this.tab().relation(), this.part()];
        if (!relation) return;
        if (this.asksToDrop()) return dropChange(relation, part);
        const table = relation.name;
        const name = this.name().trim();
        if (part.kind === 'table')
            return name && name !== part.name ? { kind: 'renameTable', table, to: name } : undefined;
        if (part.kind === 'column') {
            const column = {
                name,
                typeName: this.typeName().trim(),
                nullable: this.nullable(),
                default: this.defaultValue().trim() || null,
            };
            if (!name || !column.typeName) return;
            return part.name
                ? { kind: 'alterColumn', table, name: part.name, column }
                : { kind: 'addColumn', table, column };
        }
        if (part.kind === 'index') {
            const columns = splitList(this.columnList());
            if (!columns.length) return;
            return {
                kind: 'createIndex',
                table,
                name: name || [table.name, ...columns, 'idx'].join('_'),
                columns,
                unique: this.unique(),
            };
        }
        const target = this.targets().find(t => t.key === this.target());
        const from = this.fromColumn();
        if (!target || !from) return;
        const key = {
            name: name || `${table.name}_${from}_fkey`,
            columns: [from],
            target: target.name,
            targetColumns: [target.column],
            onDelete: this.onDelete(),
        };
        return { kind: 'addForeignKey', table, key };
    });

    constructor() {
        effect(onCleanup => {
            const change = this.change();
            this.error.set(undefined);
            if (!change) return this.statements.set([]);
            const timer = setTimeout(() => this.preview(change), PREVIEW_DELAY);
            onCleanup(() => clearTimeout(timer));
        });
    }

    protected async apply() {
        const change = this.change();
        if (!change || this.busy()) return;
        this.busy.set(true);
        this.error.set(undefined);
        try {
            await this.database().applySchemaChange(change);
            this.toasts.toast(
                'alert-success',
                this.asksToDrop() ? `Dropped ${this.label()} ${this.part().name}` : 'Structure saved',
            );
            this.closed.emit();
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.busy.set(false);
        }
    }

    protected drop() {
        if (this.part().kind === 'table') {
            this.closed.emit();
            this.database().drop({ kind: 'table', name: this.tab().name() });
        } else this.asksToDrop.set(true);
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
}

function splitList(text: string): string[] {
    return text
        .split(',')
        .map(part => part.trim())
        .filter(Boolean);
}
