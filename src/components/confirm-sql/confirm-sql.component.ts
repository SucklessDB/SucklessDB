import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { DatabaseType } from '@tauri-bindings';
import { SqlCodeComponent } from '@/components/sql-code/sql-code.component';
import { AutofocusDirective } from '@/ui-utils/autofocus/autofocus.directive';

/** The last step before anything is written: the exact SQL, and on production a name to type. */
@Component({
    selector: 'sdb-confirm-sql',
    templateUrl: './confirm-sql.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [AutofocusDirective, FormsModule, SqlCodeComponent],
    host: { class: 'block', '(keydown.escape)': 'cancelled.emit(); $event.stopPropagation(); $event.preventDefault()' },
})
export class ConfirmSqlComponent {
    public readonly statements = input<readonly string[]>();
    public readonly dialect = input.required<DatabaseType>();
    public readonly action = input.required<string>();
    /** Has to be typed first. */
    public readonly confirmName = input<string>();
    public readonly danger = input(false);
    /** Takes the focus, unless fields above are still being filled in. */
    public readonly steal = input(true);
    public readonly busy = input(false);
    /** The SQL is of an older change, so it cannot be confirmed. */
    public readonly stale = input(false);
    public readonly error = input<string>();
    public readonly confirmed = output<void>();
    public readonly cancelled = output<void>();

    protected readonly typed = signal('');
    protected readonly sql = computed(() =>
        this.statements()
            ?.map(s => `${s.replace(/;\s*$/, '')};`)
            .join('\n'),
    );
    protected readonly ready = computed(() => {
        const name = this.confirmName();
        return (
            !this.busy() &&
            !this.stale() &&
            !!this.statements()?.length &&
            (name === undefined || this.typed().trim() === name)
        );
    });

    /** Also for fields around it, so that none of them gets past the name of a production database. */
    public submit() {
        if (this.ready()) this.confirmed.emit();
    }
}
