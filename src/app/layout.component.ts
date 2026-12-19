import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { CommandPaletteComponent } from '@/components/command-palette/command-palette.component';
import { QuitGuardComponent } from '@/components/quit-guard/quit-guard.component';
import { messageOf } from '@/services/backend';
import { type Command, CommandService } from '@/services/command.service';
import { ConnectionsService } from '@/services/connections.service';
import { ConnectorService } from '@/services/connector.service';
import { SettingsService } from '@/services/settings.service';
import { makeRoomForWindowButtons } from '@/services/window-buttons';
import { WorkspaceService } from '@/services/workspace.service';
import { ToastComponent } from '@/ui-utils/toast/toast.component';
import { ToastService } from '@/ui-utils/toast/toast.service';

@Component({
    selector: 'app-root',
    templateUrl: 'layout.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [RouterOutlet, ToastComponent, CommandPaletteComponent, QuitGuardComponent],
})
export class LayoutComponent {
    private readonly router = inject(Router);
    private readonly location = inject(Location);
    private readonly settings = inject(SettingsService);
    private readonly workspace = inject(WorkspaceService);
    private readonly connections = inject(ConnectionsService);
    private readonly connector = inject(ConnectorService);
    private readonly toasts = inject(ToastService);

    constructor() {
        makeRoomForWindowButtons();
        inject(CommandService).provide(() => [...this.places(), ...this.general()]);
        this.start().catch(error => this.toasts.toast('alert-error', messageOf(error)));
    }

    /** Goes back to where the user was. Production only gets selected, so nobody ends up there by accident. */
    private async start() {
        await this.connections.load();
        const last = this.workspace.last();
        const connection = this.connections.connections().find(c => c.id === last?.connection);
        if (!connection) return;
        this.connections.selectedId.set(connection.id);
        if (last?.onScreen && !connection.config.isProduction) await this.connector.connect(connection);
    }

    /** Other connections and databases, the most recent first. */
    private places(): Command[] {
        const session = this.workspace.session();
        const recent = this.workspace.recent();
        const age = (connection: string, database?: string) => {
            const at = recent.findIndex(d => d.connection.id === connection && (!database || d.name === database));
            return at < 0 ? recent.length : at;
        };
        const go = (run: () => Promise<unknown>) => () =>
            run().catch(error => this.toasts.toast('alert-error', messageOf(error)));

        const databases = (session?.info.databases ?? [])
            .filter(name => name !== session?.lastDatabase)
            .sort((a, b) => age(session?.connection.id ?? '', a) - age(session?.connection.id ?? '', b))
            .map(
                (name): Command => ({
                    title: name,
                    group: `Databases on ${session?.connection.config.name}`,
                    hint: hintFor(session?.open[name]?.changes.count()),
                    production: session?.connection.config.isProduction,
                    run: go(() => this.workspace.openDatabase(name)),
                }),
            );
        const connections = this.connections
            .connections()
            .filter(c => c.id !== session?.connection.id)
            .toSorted((a, b) => age(a.id) - age(b.id))
            .map(
                (connection): Command => ({
                    title: connection.config.name,
                    group: 'Connections',
                    keywords: `${connection.config.host} ${connection.config.databaseName} ${connection.config.isProduction ? 'production' : ''}`,
                    hint: this.workspace.sessions()[connection.id]
                        ? hintFor(this.workspace.unsavedCount(connection.id)) || 'Connected'
                        : '',
                    production: connection.config.isProduction,
                    run: () => this.connector.connect(connection),
                }),
            );
        return this.workspace.database() ? [...connections, ...databases] : [...databases, ...connections];
    }

    private general(): Command[] {
        const group = 'Commands';
        const vim = this.settings.value().vimKeys;
        return [
            {
                title: 'Settings',
                group,
                keys: 'mod+,',
                keywords: 'config preferences',
                action: true,
                run: () => this.router.navigate(['/settings']),
            },
            {
                title: 'Keyboard shortcuts',
                group,
                keys: '?',
                keywords: 'keys help',
                action: true,
                run: () => this.router.navigate(['/shortcuts']),
            },
            {
                title: `${vim ? 'Turn off' : 'Turn on'} H J K L movement`,
                group,
                keywords: 'vim',
                action: true,
                quiet: true,
                run: () => this.settings.update({ vimKeys: !vim }),
            },
            { title: 'Go back', group, quiet: true, action: true, run: () => this.location.back() },
        ];
    }
}

function hintFor(unsaved = 0): string {
    return unsaved ? `${unsaved} unsaved` : '';
}
