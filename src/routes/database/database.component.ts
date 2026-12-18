import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CopyPanelComponent } from '@/components/copy-panel/copy-panel.component';
import { DefinitionViewComponent } from '@/components/definition-view/definition-view.component';
import { DropPanelComponent } from '@/components/drop-panel/drop-panel.component';
import { ExportPanelComponent } from '@/components/export-panel/export-panel.component';
import { NewTableViewComponent } from '@/components/new-table-view/new-table-view.component';
import { QueryViewComponent } from '@/components/query-view/query-view.component';
import { ReviewPanelComponent } from '@/components/review-panel/review-panel.component';
import { SidebarComponent } from '@/components/sidebar/sidebar.component';
import { StatusBarComponent } from '@/components/status-bar/status-bar.component';
import { TabBarComponent } from '@/components/tab-bar/tab-bar.component';
import { TableViewComponent } from '@/components/table-view/table-view.component';
import { plural } from '@/models/names';
import type { Tab } from '@/models/open-database';
import { ClipboardService } from '@/services/clipboard.service';
import { type Command, CommandService } from '@/services/command.service';
import { FocusService } from '@/services/focus.service';
import { SettingsService } from '@/services/settings.service';
import { WorkspaceService } from '@/services/workspace.service';
import { DurationPipe } from '@/ui-utils/duration/duration.pipe';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';
import { ResizeHandleComponent } from '@/ui-utils/resize-handle/resize-handle.component';
import { databaseCommands } from './database-commands';

/** A connected server: the sidebar, the open tabs and the panels above them. */
@Component({
    selector: 'sdb-database',
    templateUrl: './database.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        CopyPanelComponent,
        DefinitionViewComponent,
        DropPanelComponent,
        DurationPipe,
        ExportPanelComponent,
        KeysPipe,
        NewTableViewComponent,
        QueryViewComponent,
        ResizeHandleComponent,
        ReviewPanelComponent,
        SidebarComponent,
        StatusBarComponent,
        TabBarComponent,
        TableViewComponent,
    ],
    host: {
        class: 'grid h-full grid-rows-[minmax(0,1fr)_32px]',
        '[style.grid-template-columns]': 'columns()',
    },
})
export class DatabaseComponent {
    private readonly clipboard = inject(ClipboardService);
    private readonly focus = inject(FocusService);
    protected readonly settings = inject(SettingsService);
    protected readonly workspace = inject(WorkspaceService);

    protected readonly plural = plural;
    protected readonly database = this.workspace.database;
    /** One item, so a template can start over for another tab. */
    protected readonly shown = computed<Tab[]>(() => {
        const tab = this.database()?.active();
        return tab ? [tab] : [];
    });
    protected readonly columns = computed(() => `${this.settings.value().sidebarWidth}px minmax(0, 1fr)`);
    protected readonly unsaved = computed(() => this.database()?.changes.count() ?? 0);
    protected readonly exported = computed(() => {
        const tab = this.database()?.active();
        return tab?.kind === 'table' || tab?.kind === 'query' ? tab : undefined;
    });
    protected readonly copied = computed(() => {
        const tab = this.database()?.active();
        return tab?.kind === 'table' ? tab : undefined;
    });
    protected readonly table = computed(() => {
        const tab = this.database()?.active();
        return tab?.kind === 'table' && tab.view() === 'data' && !tab.error() ? tab : undefined;
    });
    protected readonly rowSummary = computed(() => {
        const tab = this.table();
        if (!tab) return '';
        const { first, last } = tab.cursor.range();
        const selected = last > first ? `${last - first + 1} selected, ` : '';
        const total = tab.total();
        const loaded = tab.loadedCount().toLocaleString('en-US');
        if (total !== null) return `${selected}${loaded} of ${plural(total, 'row')}`;
        // Counting gave up, so the server's own guess has to do. It knows nothing about a filter.
        const estimate = tab.filter() ? undefined : tab.relation()?.estimatedRows;
        return `${selected}${loaded} of ${estimate ? `about ${plural(estimate, 'row')}` : 'many rows'}`;
    });

    constructor() {
        this.focus.focus('sidebar');
        inject(CommandService).provide(() => this.commands());
        // A closing panel takes the focus with it, and the keyboard would have nowhere to go.
        afterRenderEffect(() => {
            const hasPanel = !!this.database()?.panel();
            if (!hasPanel && document.activeElement === document.body) this.focus.focus('main');
        });
    }

    protected review() {
        this.database()?.panel.set('review');
    }

    private commands(): Command[] {
        const database = this.database();
        const group = 'Commands';
        const own: Command[] = [
            {
                title: 'All connections',
                group,
                keys: 'shift+0',
                keywords: 'home list switch',
                run: () => this.workspace.home(),
            },
            {
                title: 'Go to the sidebar',
                group,
                keys: 's',
                quiet: true,
                action: true,
                run: () => this.focus.focus('sidebar'),
            },
            { title: 'Back', group, keys: 'Escape', quiet: true, run: () => this.back() },
            {
                title: 'Reload databases',
                group,
                quiet: true,
                keywords: 'refresh',
                action: true,
                run: () => this.workspace.refreshDatabases(),
            },
            this.disconnectCommand(),
        ];
        return database ? [...databaseCommands(database, this.focus, this.clipboard), ...own] : own;
    }

    private disconnectCommand(): Command {
        const unsaved = this.workspace.unsavedCount(this.workspace.session()?.connection.id ?? '');
        return {
            title: unsaved ? `Disconnect and lose ${plural(unsaved, 'unsaved change')}` : 'Disconnect',
            group: 'Commands',
            // Not by a single key when it would throw work away.
            keys: unsaved ? undefined : 'shift+x',
            quiet: !!this.database(),
            action: true,
            keywords: 'close',
            run: () => this.workspace.disconnect(),
        };
    }

    /** Escape closes the nearest thing, then walks to the sidebar and home. */
    private back() {
        const database = this.database();
        const tab = database?.active();
        const cursor = tab?.kind === 'table' ? tab.cursor : tab?.kind === 'query' ? tab.run()?.cursor : undefined;
        if (database?.panel()) database.panel.set(undefined);
        else if (this.focus.region() === 'sidebar') this.workspace.home();
        else if (cursor?.detailOpen()) cursor.detailOpen.set(false);
        else this.focus.focus('sidebar');
    }
}
