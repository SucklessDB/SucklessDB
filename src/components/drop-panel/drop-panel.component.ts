import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { commands, type ObjectRef } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { findRelation, objectLabel, plural } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import { call, messageOf } from '@/services/backend';
import { previewed } from '@/services/previewed';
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
                [statements]="preview.statements()"
                [stale]="!preview.ready()"
                [dialect]="database().dialect"
                [confirmName]="database().confirmName()"
                [busy]="busy()"
                [error]="error() ?? preview.error()"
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

    protected readonly busy = signal(false);
    protected readonly label = computed(() => objectLabel(this.object(), this.database().catalog()));
    private readonly change = computed(() => ({ kind: 'dropObject' as const, object: this.object() }));

    protected readonly error = linkedSignal<unknown, string | undefined>({
        source: this.change,
        computation: () => undefined,
    });

    protected readonly warning = computed(() => {
        const object = this.object();
        if (object.kind !== 'table') return '';
        const rows = findRelation(this.database().catalog(), object.name)?.estimatedRows;
        return rows ? `About ${plural(rows, 'row')} will be deleted with it.` : 'Its rows will be deleted with it.';
    });

    protected readonly preview = previewed(this.change, change =>
        call(commands.previewSchemaChange(this.database().ref, change)),
    );

    protected async drop() {
        const change = this.preview.ready();
        if (!change) return;
        const { kind, name } = this.label();
        this.busy.set(true);
        try {
            await this.database().applySchemaChange(change);
            this.database().panel.set(undefined);
            this.toasts.toast('alert-success', `Dropped ${kind} ${name}`);
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.busy.set(false);
        }
    }
}
