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
import { FormsModule } from '@angular/forms';
import { save } from '@tauri-apps/plugin-dialog';
import { commands, type ExportRequest, type ExportSource } from '@tauri-bindings';
import type { GridCursor, GridData } from '@/models/grid';
import { plural } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import type { QueryTab } from '@/models/query-tab';
import type { TableTab } from '@/models/table-tab';
import { call, messageOf } from '@/services/backend';
import { ClipboardService } from '@/services/clipboard.service';
import { SettingsService } from '@/services/settings.service';
import { CheckboxComponent } from '@/ui-utils/checkbox/checkbox.component';
import { type Segment, SegmentedComponent } from '@/ui-utils/segmented/segmented.component';
import { ToastService } from '@/ui-utils/toast/toast.service';

type Scope = 'all' | 'selected';

const PREVIEW_ROWS = 5;
const PREVIEW_DELAY = 150;

/** Above the rows, so they can still be filtered and selected while it is open. */
@Component({
    selector: 'sdb-export-panel',
    templateUrl: './export-panel.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [CheckboxComponent, FormsModule, SegmentedComponent],
    host: { '(keydown.escape)': 'close(); $event.preventDefault()' },
})
export class ExportPanelComponent {
    private readonly clipboard = inject(ClipboardService);
    private readonly toasts = inject(ToastService);
    protected readonly settings = inject(SettingsService);

    public readonly database = input.required<OpenDatabase>();
    public readonly tab = input.required<TableTab | QueryTab>();

    protected readonly formats: Segment<'csv' | 'sql'>[] = [
        { value: 'csv', label: 'CSV' },
        { value: 'sql', label: 'SQL' },
    ];
    protected readonly separators: Segment<string>[] = [
        { value: ',', label: 'Comma' },
        { value: ';', label: 'Semicolon' },
        { value: '\t', label: 'Tab' },
    ];

    protected readonly busy = signal(false);
    protected readonly error = signal<string | undefined>(undefined);
    protected readonly preview = signal('');

    private readonly grid = computed<{ data: GridData; cursor: GridCursor } | undefined>(() => {
        const tab = this.tab();
        if (tab.kind === 'table') return { data: tab, cursor: tab.cursor };
        const run = tab.run();
        return run?.result()?.columns.length ? { data: run, cursor: run.cursor } : undefined;
    });
    private readonly selectedCount = computed(() => {
        const cursor = this.grid()?.cursor;
        if (cursor?.anchor() === undefined) return 0;
        const { first, last } = cursor.range();
        return last - first + 1;
    });
    private readonly totalCount = computed(() => {
        const tab = this.tab();
        return tab.kind === 'table' ? tab.total() : (tab.run()?.result()?.total ?? 0);
    });
    /** Follows the selection until the user picks by hand. */
    protected readonly scope = linkedSignal<Scope>(() => (this.selectedCount() ? 'selected' : 'all'));
    protected readonly scopes = computed<Segment<Scope>[]>(() => {
        const [tab, total, selected] = [this.tab(), this.totalCount(), this.selectedCount()];
        const all = tab.kind === 'table' && tab.filter() ? 'Matching filter' : 'All';
        return [
            { value: 'all', label: total === null ? all : `${all}, ${total.toLocaleString('en-US')}` },
            { value: 'selected', label: selected ? `Selected, ${selected}` : 'Selected', disabled: !selected },
        ];
    });
    protected readonly isTable = computed(() => {
        const tab = this.tab();
        return tab.kind === 'table' && tab.isTable();
    });
    protected readonly target = linkedSignal(() => {
        const tab = this.tab();
        return tab.kind === 'table'
            ? tab.name().name
            : (tab.run()?.sql.match(/\bfrom\s+(?:\w+\.)?"?`?(\w+)/i)?.[1] ?? 'result');
    });
    protected readonly action = computed(() => {
        const count = this.scope() === 'selected' ? this.selectedCount() : this.totalCount();
        return `Save ${count === null ? 'rows' : plural(count, 'row')} as ${this.settings.value().exportFormat.toUpperCase()}`;
    });
    protected readonly hasUnsaved = computed(() => {
        const tab = this.tab();
        return tab.kind === 'table' && this.database().changes.touches(tab.name());
    });

    private readonly source = computed<ExportSource | undefined>(() => {
        const [tab, grid] = [this.tab(), this.grid()];
        if (!grid) return;
        if (this.scope() === 'selected') {
            const { first, last } = grid.cursor.range();
            // What the server holds, so a row with unsaved edits is the same in every export.
            const rows =
                tab.kind === 'table'
                    ? tab.savedRows(first, last)
                    : (tab
                          .run()
                          ?.result()
                          ?.rows.slice(first, last + 1) ?? []);
            return { kind: 'rows', columns: [...grid.data.columns()], rows: rows.map(row => [...row]) };
        }
        if (tab.kind === 'table') return { kind: 'table', selection: tab.selection };
        const run = tab.run();
        const result = run?.result();
        if (!run || !result) return;
        const isWhole = result.rows.length === result.total;
        return isWhole ? { kind: 'rows', columns: result.columns, rows: result.rows } : { kind: 'query', sql: run.sql };
    });
    private readonly request = computed<ExportRequest | undefined>(() => {
        const source = this.source();
        if (!source) return;
        const { exportFormat, csvHeader, csvSeparator, exportCreateTable } = this.settings.value();
        return {
            source,
            format:
                exportFormat === 'csv'
                    ? { kind: 'csv', separator: csvSeparator, header: csvHeader }
                    : { kind: 'sql', table: this.target().trim(), createTable: this.isTable() && exportCreateTable },
            limit: null,
        };
    });

    constructor() {
        effect(onCleanup => {
            const request = this.request();
            if (!request) return this.preview.set('');
            const timer = setTimeout(() => this.loadPreview(request), PREVIEW_DELAY);
            onCleanup(() => clearTimeout(timer));
        });
    }

    protected async save() {
        const request = this.request();
        if (!request || this.busy()) return;
        const { exportFormat } = this.settings.value();
        const path = await save({
            defaultPath: `${this.target().trim() || 'export'}.${exportFormat}`,
            filters: [{ name: exportFormat.toUpperCase(), extensions: [exportFormat] }],
        });
        if (!path) return;
        await this.work(async () => {
            const count = await call(commands.exportFile(this.database().ref, request, path));
            this.toasts.toast('alert-success', `Saved ${plural(count, 'row')} to ${path.split(/[\\/]/).at(-1)}`);
        });
    }

    protected async copy() {
        const request = this.request();
        if (!request || this.busy()) return;
        await this.work(async () => {
            await this.clipboard.copy(await call(commands.exportText(this.database().ref, request)));
        });
    }

    protected close() {
        this.database().panel.set(undefined);
    }

    private async loadPreview(request: ExportRequest) {
        try {
            const text = await call(commands.exportText(this.database().ref, previewOf(request)));
            if (request !== this.request()) return;
            this.preview.set(text.trimEnd());
            this.error.set(undefined);
        } catch (error) {
            if (request === this.request()) this.error.set(messageOf(error));
        }
    }

    private async work(run: () => Promise<void>) {
        this.busy.set(true);
        this.error.set(undefined);
        try {
            await run();
            this.close();
        } catch (error) {
            this.error.set(messageOf(error));
        } finally {
            this.busy.set(false);
        }
    }
}

/** Selected rows are sent to the backend, and the preview needs only a few of them. */
function previewOf({ source, format }: ExportRequest): ExportRequest {
    const few = source.kind === 'rows' ? { ...source, rows: source.rows.slice(0, PREVIEW_ROWS) } : source;
    return { source: few, format, limit: PREVIEW_ROWS };
}
