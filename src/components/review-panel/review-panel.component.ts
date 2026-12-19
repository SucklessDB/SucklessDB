import {
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    inject,
    input,
    linkedSignal,
    signal,
} from '@angular/core';
import { commands } from '@tauri-bindings';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { plural } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import { call, messageOf } from '@/services/backend';
import { previewed } from '@/services/previewed';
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
                [statements]="preview.statements()"
                [stale]="!preview.ready()"
                [dialect]="database().dialect"
                [confirmName]="database().confirmName()"
                [busy]="saving()"
                [error]="error() ?? preview.error()"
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

    protected readonly saving = signal(false);

    // The grid stays usable under the panel, so the edits can still change.
    private readonly changes = computed(() => this.database().changes.list());
    protected readonly preview = previewed(this.changes, changes =>
        call(commands.previewChanges(this.database().ref, changes)),
    );
    protected readonly error = linkedSignal<unknown, string | undefined>({
        source: this.changes,
        computation: () => undefined,
    });

    constructor() {
        effect(() => {
            if (!this.changes().length) this.database().panel.set(undefined);
        });
    }

    protected count() {
        return plural(this.database().changes.count(), 'change');
    }

    protected async save() {
        const database = this.database();
        const changes = this.preview.ready();
        if (!changes) return;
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
        this.database().changes.discard();
    }
}
