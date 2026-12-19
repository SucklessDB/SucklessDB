import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { plural } from '@/models/names';
import { WorkspaceService } from '@/services/workspace.service';
import { AutofocusDirective } from '@/ui-utils/autofocus/autofocus.directive';

/** Tabs come back after a restart, edited rows do not. So closing the window asks about them first. */
@Component({
    selector: 'sdb-quit-guard',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [AutofocusDirective],
    template: `
        @if (asking() && unsaved()) {
            <div
                class="flex items-center gap-2 border-t border-base-content/10 bg-base-300 px-5 py-3"
                role="alert"
                (keydown.escape)="stay(); $event.preventDefault()"
            >
                <p class="mr-2">Quitting loses {{ unsaved() }}.</p>
                <button type="button" class="btn btn-sm" sdbAutofocus (click)="stay()">Keep working</button>
                <button type="button" class="btn btn-sm btn-ghost text-error" (click)="quit()">Quit anyway</button>
            </div>
        }
    `,
})
export class QuitGuardComponent {
    private readonly workspace = inject(WorkspaceService);
    private hadFocus: Element | null = null;

    protected readonly asking = signal(false);
    protected readonly unsaved = computed(() =>
        Object.values(this.workspace.sessions())
            .map(({ connection }) => ({
                name: connection.config.name,
                count: this.workspace.unsavedCount(connection.id),
            }))
            .filter(({ count }) => count)
            .map(({ name, count }) => `${plural(count, 'unsaved change')} in ${name}`)
            .join(' and '),
    );

    constructor() {
        if (!isTauri()) return;
        getCurrentWindow().onCloseRequested(event => {
            this.workspace.write();
            if (!this.unsaved()) return;
            event.preventDefault();
            if (!this.asking()) this.hadFocus = document.activeElement;
            this.asking.set(true);
        });
    }

    protected stay() {
        this.asking.set(false);
        if (this.hadFocus instanceof HTMLElement) this.hadFocus.focus();
    }

    protected quit() {
        getCurrentWindow().destroy();
    }
}
