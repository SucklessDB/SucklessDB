import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { commands } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { plural } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import { call, messageOf } from '@/services/backend';
import { ToastService } from '@/ui-utils/toast/toast.service';

/** Every unsaved edit as SQL. Saving runs exactly what is shown, all of it or nothing. */
@Component({
    selector: 'sdb-review-panel',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ConfirmSqlComponent],
    template: `
        <div class="grid gap-3 p-4">
            <h2 class="font-medium">Save {{ count() }} to {{ database().name }}</h2>
            <sdb-confirm-sql
                action="Save changes"
                [statements]="statements()"
                [dialect]="database().dialect"
                [confirmName]="database().confirmName()"
                [busy]="saving()"
                [error]="error()"
                (confirmed)="save()"
                (cancelled)="database().panel.set(undefined)"
            >
                <button extra type="button" class="btn btn-ghost btn-sm ml-auto text-error" (click)="discard()">Discard all</button>
            </sdb-confirm-sql>
        </div>
    `,
})
export class ReviewPanelComponent {
    private readonly toasts = inject(ToastService);
    public readonly database = input.required<OpenDatabase>();

    protected readonly statements = signal<string[] | undefined>(undefined);
    protected readonly saving = signal(false);
    protected readonly error = signal<string | undefined>(undefined);

    constructor() {
        // The grid stays usable under the panel, so the edits can still change.
        effect(() => {
            const database = this.database();
            const changes = database.changes.list();
            if (!changes.length) return database.panel.set(undefined);
            this.error.set(undefined);
            call(commands.previewChanges(database.ref, changes)).then(
                statements => changes === database.changes.list() && this.statements.set(statements),
                error => this.error.set(messageOf(error)),
            );
        });
    }

    protected count() {
        return plural(this.database().changes.count(), 'change');
    }

    protected async save() {
        const database = this.database();
        const changes = database.changes.list();
        this.saving.set(true);
        this.error.set(undefined);
        try {
            await call(commands.applyChanges(database.ref, changes));
            database.changes.clear();
            database.reloadTables(changes.map(c => c.relation));
            this.toasts.toast('alert-success', 'Changes saved');
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.saving.set(false);
        }
    }

    protected discard() {
        this.database().changes.clear();
    }
}
