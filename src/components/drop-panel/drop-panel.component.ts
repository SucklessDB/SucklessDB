import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { commands, type ObjectRef } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { findRelation, objectLabel, plural } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import { call, messageOf } from '@/services/backend';
import { ToastService } from '@/ui-utils/toast/toast.service';

/** Asks before a table, view, routine or trigger is dropped. */
@Component({
    selector: 'sdb-drop-panel',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ConfirmSqlComponent],
    template: `
        <div class="grid gap-3 p-4">
            <h2 class="font-medium">Drop {{ label().kind }} {{ label().name }}?</h2>
            <sdb-confirm-sql
                [action]="'Drop ' + label().kind"
                [danger]="true"
                [statements]="statements()"
                [dialect]="database().dialect"
                [confirmName]="database().confirmName()"
                [busy]="busy()"
                [error]="error()"
                (confirmed)="drop()"
                (cancelled)="database().panel.set(undefined)"
            >
                @if (warning(); as warning) {
                    <p class="text-base-content/60">{{ warning }}</p>
                }
            </sdb-confirm-sql>
        </div>
    `,
})
export class DropPanelComponent {
    private readonly toasts = inject(ToastService);
    public readonly database = input.required<OpenDatabase>();
    public readonly object = input.required<ObjectRef>();

    protected readonly statements = signal<string[] | undefined>(undefined);
    protected readonly busy = signal(false);
    protected readonly error = signal<string | undefined>(undefined);
    protected readonly label = computed(() => objectLabel(this.object(), this.database().catalog()));
    private readonly change = computed(() => ({ kind: 'dropObject' as const, object: this.object() }));

    protected readonly warning = computed(() => {
        const object = this.object();
        if (object.kind !== 'table') return '';
        const rows = findRelation(this.database().catalog(), object.name)?.estimatedRows;
        return rows ? `About ${plural(rows, 'row')} will be deleted with it.` : 'Its rows will be deleted with it.';
    });

    constructor() {
        effect(() => {
            this.error.set(undefined);
            call(commands.previewSchemaChange(this.database().ref, this.change())).then(
                statements => this.statements.set(statements),
                error => this.error.set(messageOf(error)),
            );
        });
    }

    protected async drop() {
        const { kind, name } = this.label();
        this.busy.set(true);
        try {
            await this.database().applySchemaChange(this.change());
            this.database().panel.set(undefined);
            this.toasts.toast('alert-success', `Dropped ${kind} ${name}`);
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.busy.set(false);
        }
    }
}
