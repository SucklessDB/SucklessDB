import {
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    inject,
    input,
    linkedSignal,
    signal,
    untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { type CopyRequest, type CopySummary, commands, type DatabaseRef, type OnExisting } from '@tauri-bindings';
import { displayName, plural } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import { parseKey } from '@/models/pending-changes';
import type { TableTab } from '@/models/table-tab';
import { call, messageOf } from '@/services/backend';
import { ConnectionsService } from '@/services/connections.service';
import { SettingsService } from '@/services/settings.service';
import { WorkspaceService } from '@/services/workspace.service';
import { CheckboxComponent } from '@/ui-utils/checkbox/checkbox.component';
import { type Segment, SegmentedComponent } from '@/ui-utils/segmented/segmented.component';
import { ToastService } from '@/ui-utils/toast/toast.service';

type Scope = 'selected' | 'all';

/** Copies rows to the same table in another database. Shows what would happen before anything is written. */
@Component({
    selector: 'sdb-copy-panel',
    templateUrl: './copy-panel.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CheckboxComponent, FormsModule, SegmentedComponent],
    host: { '(keydown.escape)': 'close(); $event.preventDefault()' },
})
export class CopyPanelComponent {
    private readonly connectionsService = inject(ConnectionsService);
    private readonly workspace = inject(WorkspaceService);
    private readonly settings = inject(SettingsService);
    private readonly toasts = inject(ToastService);

    public readonly database = input.required<OpenDatabase>();
    public readonly tab = input.required<TableTab>();

    /** Other connections, and this one when it has another database. */
    protected readonly connections = computed(() => {
        const own = this.database().connection;
        const hasMore = (this.workspace.sessions()[own.id]?.info.databases.length ?? 0) > 1;
        return this.connectionsService
            .connections()
            .filter(c => c.config.dbType === own.config.dbType && (c.id !== own.id || hasMore));
    });
    protected readonly connectionId = linkedSignal(() => {
        const all = this.connections();
        return (all.find(c => c.id !== this.database().connection.id && !c.config.isProduction) ?? all[0])?.id;
    });
    private readonly connection = computed(() => this.connections().find(c => c.id === this.connectionId()));
    protected readonly databases = computed(() => {
        const own = this.database();
        const session = this.workspace.sessions()[this.connectionId() ?? ''];
        return session?.info.databases.filter(name => session.connection.id !== own.connection.id || name !== own.name);
    });
    protected readonly databaseName = linkedSignal(() => {
        const all = this.databases();
        const usual = this.connection()?.config.databaseName;
        return all?.find(name => name === this.database().name) ?? all?.find(name => name === usual) ?? all?.[0];
    });

    protected readonly scope = linkedSignal<Scope>(() =>
        this.tab().cursor.anchor() === undefined ? 'all' : 'selected',
    );
    protected readonly onExisting = signal<OnExisting>('keep');
    protected readonly includeLinked = signal(true);
    protected readonly typed = signal('');
    protected readonly summary = signal<CopySummary | undefined>(undefined);
    protected readonly loading = signal(false);
    protected readonly writing = signal(false);
    protected readonly error = signal<string | undefined>(undefined);

    protected readonly title = computed(() => this.tab().title());
    private readonly keys = computed(() =>
        this.tab()
            .selectedRows()
            .filter(row => row.state !== 'new')
            .map(row => parseKey(row.id)),
    );
    protected readonly scopes = computed<Segment<Scope>[]>(() => {
        const [count, total] = [this.keys().length, this.tab().total()];
        const all = this.tab().filter() ? 'Matching filter' : 'Whole table';
        return [
            { value: 'selected', label: `${count > 1 ? 'Selected' : 'Current row'}, ${count}`, disabled: !count },
            { value: 'all', label: total === null ? all : `${all}, ${total.toLocaleString('en-US')}` },
        ];
    });
    protected readonly existing: Segment<OnExisting>[] = [
        { value: 'keep', label: 'Keep what is there' },
        { value: 'overwrite', label: 'Overwrite' },
    ];
    protected readonly confirmName = computed(() =>
        this.connection()?.config.isProduction && this.settings.value().confirmProduction
            ? this.databaseName()
            : undefined,
    );
    protected readonly hasUnsaved = computed(() => this.database().changes.touches(this.tab().name()));

    private readonly target = computed<DatabaseRef | undefined>(() => {
        const [connection, database] = [this.connectionId(), this.databaseName()];
        return connection && database && this.databases() ? { connection, database } : undefined;
    });
    private readonly request = computed<CopyRequest>(() => ({
        rows:
            this.scope() === 'all'
                ? { kind: 'matching', selection: this.tab().selection }
                : { kind: 'keys', relation: this.tab().name(), keys: this.keys() },
        onExisting: this.onExisting(),
        includeLinked: this.includeLinked(),
    }));
    protected readonly lines = computed(() => {
        const summary = this.summary();
        if (!summary) return [];
        const catalog = this.database().catalog();
        const overwrite = this.onExisting() === 'overwrite';
        return summary.steps.flatMap(step => {
            const name = displayName(step.relation, catalog);
            if (!step.requested)
                return [{ label: `Linked rows added to ${name}`, count: step.added, tone: 'text-info' }];
            return [
                { label: `New in ${name}`, count: step.added, tone: '' },
                {
                    label: overwrite ? 'Overwritten' : 'Different, kept as they are',
                    count: step.different,
                    tone: overwrite && step.different ? 'text-warning' : '',
                },
                { label: 'Already identical', count: step.identical, tone: '' },
            ];
        });
    });
    protected readonly ready = computed(() => {
        const summary = this.summary();
        const name = this.confirmName();
        const busy = this.loading() || this.writing();
        return (
            !busy && !!summary?.writes && !summary.missingLinks && (name === undefined || this.typed().trim() === name)
        );
    });
    protected readonly action = computed(() => {
        const summary = this.summary();
        if (!summary) return 'Copy';
        if (summary.missingLinks) return 'Linked rows missing';
        return summary.writes ? `Copy ${plural(summary.writes, 'row')}` : 'Nothing to copy';
    });

    constructor() {
        effect(() => {
            const connection = this.connection();
            if (!connection || this.databases()) return;
            untracked(() => this.workspace.ensureSession(connection)).catch(error => this.error.set(messageOf(error)));
        });
        effect(() => {
            const [target, request] = [this.target(), this.request()];
            if (target) untracked(() => this.compare(target, request));
        });
    }

    protected async copy() {
        const target = this.target();
        if (!target || !this.ready()) return;
        this.writing.set(true);
        this.error.set(undefined);
        try {
            const { writes } = await call(commands.copyRows(this.database().ref, target, this.request(), true));
            this.toasts.toast(
                'alert-success',
                `Copied ${plural(writes, 'row')} to ${target.database} on ${this.connection()?.config.name}`,
            );
            this.workspace.sessions()[target.connection]?.open[target.database]?.reloadTables();
            this.close();
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.writing.set(false);
        }
    }

    protected close() {
        this.database().panel.set(undefined);
    }

    private async compare(target: DatabaseRef, request: CopyRequest) {
        const isCurrent = () => target === this.target() && request === this.request();
        this.loading.set(true);
        this.error.set(undefined);
        this.summary.set(undefined);
        try {
            const summary = await call(commands.copyRows(this.database().ref, target, request, false));
            if (isCurrent()) this.summary.set(summary);
        } catch (error) {
            if (isCurrent()) this.error.set(messageOf(error));
        } finally {
            if (isCurrent()) this.loading.set(false);
        }
    }
}
