import { NgTemplateOutlet } from '@angular/common';
import {
    ChangeDetectionStrategy,
    Component,
    computed,
    type ElementRef,
    effect,
    inject,
    signal,
    untracked,
    viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { SavedConnection } from '@tauri-bindings';
import { type ConnectionDraft, ConnectionFormComponent } from '@/components/connection-form/connection-form.component';
import { LogoComponent } from '@/components/logo/logo.component';
import { StatusBarComponent } from '@/components/status-bar/status-bar.component';
import { plural } from '@/models/names';
import { messageOf } from '@/services/backend';
import { type Command, CommandService, showKeys } from '@/services/command.service';
import { ConnectionsService } from '@/services/connections.service';
import { type Attempt, ConnectorService } from '@/services/connector.service';
import { FocusService } from '@/services/focus.service';
import { IS_MAC } from '@/services/platform';
import { WorkspaceService } from '@/services/workspace.service';
import { AutofocusDirective } from '@/ui-utils/autofocus/autofocus.directive';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';
import { ToastService } from '@/ui-utils/toast/toast.service';

/** What is open under the selected row. */
type Unrolled = 'form' | 'delete';

const NEW = 'new';

@Component({
    selector: 'app-connections',
    templateUrl: './connections.component.html',
    imports: [
        AutofocusDirective,
        ConnectionFormComponent,
        FormsModule,
        LogoComponent,
        NgTemplateOutlet,
        ShortcutPipe,
        StatusBarComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'flex h-full flex-col' },
})
export class ConnectionsComponent {
    protected readonly service = inject(ConnectionsService);
    protected readonly connector = inject(ConnectorService);
    protected readonly workspace = inject(WorkspaceService);
    protected readonly commands = inject(CommandService);
    private readonly focus = inject(FocusService);
    private readonly toasts = inject(ToastService);
    private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

    protected readonly NEW = NEW;
    protected readonly plural = plural;
    protected readonly mod = IS_MAC ? '⌘' : 'Ctrl';
    protected readonly unrolled = signal<Unrolled | undefined>(undefined);
    protected readonly formError = signal<string | undefined>(undefined);
    protected readonly selectedId = computed(
        () => this.service.selectedId() ?? this.service.connections()[0]?.id ?? NEW,
    );
    protected readonly selected = computed(() => this.service.connections().find(c => c.id === this.selectedId()));
    protected readonly onEntered = this.focus.register(
        'main',
        () => this.list().nativeElement.focus(),
        () =>
            this.unrolled()
                ? []
                : [
                      { keys: 'Enter', label: 'connect' },
                      { keys: this.commands.shown('edit'), label: 'edit' },
                      { keys: this.commands.shown('new'), label: 'new' },
                      { keys: showKeys('mod+k'), label: 'all commands' },
                  ],
    );

    constructor() {
        this.commands.provide(() => this.ownCommands());
        this.focus.focus('main');
        effect(() => {
            const attempt = this.connector.attempt();
            if (attempt) untracked(() => this.service.selectedId.set(attempt.id));
        });
    }

    protected select(id: string) {
        if (id === this.selectedId()) return;
        this.fold();
        this.service.selectedId.set(id);
    }

    /** The mouse selects too, but never closes what is open under a row. */
    protected point(id: string) {
        if (!this.unrolled() && !this.connector.attempt()) this.select(id);
    }

    /** The form is open under this row and its name is typed right in it. */
    protected isEditing(id: string): boolean {
        return this.unrolled() === 'form' && id === this.selectedId();
    }

    protected activate(id: string) {
        // A click next to the name must not throw away what was typed.
        if (this.isEditing(id)) return;
        this.select(id);
        const connection = this.selected();
        if (!connection) return this.unroll('form');
        this.fold();
        this.connector.connect(connection);
    }

    protected unroll(what: Unrolled) {
        this.connector.dismiss();
        this.formError.set(undefined);
        this.unrolled.set(what);
    }

    protected fold() {
        this.connector.dismiss();
        this.unrolled.set(undefined);
        this.focus.focus('main');
    }

    protected async save({ config, secrets, connect }: ConnectionDraft) {
        try {
            const saved = await this.service.save(this.selected()?.id ?? null, config, secrets);
            this.fold();
            if (connect) this.connector.connect(saved);
        } catch (error) {
            this.formError.set(messageOf(error));
        }
    }

    protected async delete(connection: SavedConnection) {
        const index = this.service.connections().indexOf(connection);
        try {
            await this.service.delete(connection.id);
        } catch (error) {
            if (this.service.connections().some(c => c.id === connection.id)) {
                return this.formError.set(messageOf(error));
            }
            this.toasts.toast('alert-error', messageOf(error));
        }
        const left = this.service.connections();
        this.service.selectedId.set(left[Math.min(index, left.length - 1)]?.id);
        this.fold();
    }

    protected attemptOf(connection: SavedConnection): Attempt | undefined {
        const attempt = this.connector.attempt();
        return attempt?.id === connection.id ? attempt : undefined;
    }

    protected failure(attempt: Attempt) {
        return attempt.state === 'failed' ? attempt.message : undefined;
    }

    protected unknownHost(attempt: Attempt) {
        return attempt.state === 'unknownHost' ? attempt : undefined;
    }

    /** Edits that closing the connection would throw away. */
    protected unsaved(connection: SavedConnection): string {
        const count = this.workspace.unsavedCount(connection.id);
        return count ? plural(count, 'unsaved change') : '';
    }

    protected onKeydown(event: KeyboardEvent) {
        // The form and buttons inside of the list have their own keys.
        if (event.target !== event.currentTarget) return;
        const direction = this.commands.direction(event);
        if (direction?.rows) this.move(direction.rows);
        else if (event.key === 'Enter') this.activate(this.selectedId());
        else if (event.key === 'Escape') this.fold();
        else return;
        event.preventDefault();
    }

    private move(step: number) {
        const ids = [NEW, ...this.service.connections().map(c => c.id)];
        const at = ids.indexOf(this.selectedId()) + step;
        this.select(ids[Math.max(0, Math.min(at, ids.length - 1))]);
    }

    private ownCommands(): Command[] {
        const group = 'Commands';
        const selected = this.selected();
        const own: Command[] = [
            {
                title: 'New connection',
                group,
                shortcut: 'new',
                keywords: 'add database',
                action: true,
                run: () => this.openNew(),
            },
        ];
        if (!selected || this.unrolled()) return own;
        const { name } = selected.config;
        return [
            {
                title: `Edit ${name}`,
                group,
                shortcut: 'edit',
                keywords: 'change password host',
                action: true,
                run: () => this.unroll('form'),
            },
            {
                title: `Delete ${name}`,
                group,
                shortcut: 'delete',
                keywords: 'remove',
                action: true,
                run: () => this.unroll('delete'),
            },
            ...(this.workspace.sessions()[selected.id] ? [this.disconnectCommand(selected)] : []),
            ...own,
        ];
    }

    private disconnectCommand(connection: SavedConnection): Command {
        return {
            title: `Disconnect ${connection.config.name}`,
            group: 'Commands',
            shortcut: 'disconnect',
            keywords: 'close',
            action: true,
            run: () => this.workspace.disconnect(connection.id),
        };
    }

    private openNew() {
        this.service.selectedId.set(NEW);
        this.unroll('form');
    }
}
