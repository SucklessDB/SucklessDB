import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { DataGridComponent } from '@/components/data-grid/data-grid.component';
import { SqlEditorComponent } from '@/components/sql-editor/sql-editor.component';
import { plural } from '@/models/names';
import type { QueryRun, QueryTab, Statement } from '@/models/query-tab';
import { summary, writes } from '@/models/sql';
import { type Command, CommandService, showKeys } from '@/services/command.service';
import { FocusService } from '@/services/focus.service';
import { SettingsService } from '@/services/settings.service';
import { DurationPipe } from '@/ui-utils/duration/duration.pipe';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';
import { ResizeHandleComponent } from '@/ui-utils/resize-handle/resize-handle.component';

/** The SQL editor with results under it. */
@Component({
    selector: 'sdb-query-view',
    templateUrl: './query-view.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        ConfirmSqlComponent,
        DataGridComponent,
        DurationPipe,
        KeysPipe,
        ResizeHandleComponent,
        SqlEditorComponent,
    ],
    host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class QueryViewComponent {
    protected readonly focus = inject(FocusService);
    protected readonly settings = inject(SettingsService);
    public readonly tab = input.required<QueryTab>();

    private readonly editor = viewChild.required(SqlEditorComponent);
    private readonly grid = viewChild(DataGridComponent);

    protected readonly summary = summary;
    protected readonly plural = plural;
    protected readonly stoppedEarly = computed(
        () => !this.tab().runningId() && this.tab().runs().length !== this.tab().planned(),
    );
    /** Statements that write to production, waiting for a confirmation. */
    protected readonly asking = signal<Statement[] | undefined>(undefined);
    protected readonly askingSql = computed(() => this.asking()?.map(s => s.sql));
    protected readonly errorAt = computed(() => {
        const run = this.tab().run();
        const position = run?.error()?.position;
        return run && position !== undefined ? run.offset + position : undefined;
    });

    protected readonly onEditorEntered = this.focus.register(
        'editor',
        () => this.editor().focus(),
        () => {
            if (this.tab().runningId()) return [{ keys: 'Esc', label: 'stop' }];
            return [
                { keys: showKeys('mod+Enter'), label: 'run' },
                { keys: showKeys('mod+shift+Enter'), label: 'run all' },
                this.grid()
                    ? { keys: 'Esc', label: 'to results' }
                    : { keys: showKeys('mod+0'), label: 'to the sidebar' },
            ];
        },
    );
    protected readonly onGridEntered = this.focus.register(
        'main',
        () => (this.grid() ?? this.editor()).focus(),
        () => [
            { keys: 'Enter', label: 'to the query' },
            { keys: 'Space', label: 'row detail' },
            { keys: 'Y', label: 'copy' },
        ],
    );

    constructor() {
        this.focus.focus('editor');
        inject(CommandService).provide(() => this.commands());
    }

    protected async run(statements: Statement[]) {
        const { database } = this.tab();
        if (database.confirmName() && statements.some(s => writes(s.sql))) this.asking.set(statements);
        else await this.execute(statements);
    }

    protected async confirm() {
        const statements = this.asking();
        this.asking.set(undefined);
        this.focus.focus('editor');
        if (statements) await this.execute(statements);
    }

    protected decline() {
        this.asking.set(undefined);
        this.focus.focus('editor');
    }

    protected select(index: number) {
        this.tab().selected.set(index);
        this.focus.focus('main');
    }

    /** Escape stops what runs, then goes to the results. Without any it stays, so nobody is thrown out while writing. */
    protected leaveEditor() {
        if (this.tab().runningId()) this.tab().cancel();
        else if (this.asking()) this.decline();
        else if (this.grid()) this.focus.focus('main');
    }

    protected cut(run: QueryRun): string {
        const result = run.result();
        return result && result.total > result.rows.length
            ? `first ${result.rows.length.toLocaleString('en-US')} of `
            : '';
    }

    private async execute(statements: Statement[]) {
        await this.tab().execute(statements);
    }

    private commands(): Command[] {
        const tab = this.tab();
        const group = tab.title();
        const find: Command = {
            title: 'Find in the query',
            group,
            keys: 'mod+f',
            keywords: 'search text',
            action: true,
            run: () => this.editor().find(),
        };
        if (tab.runningId()) {
            return [
                find,
                {
                    title: 'Cancel the running query',
                    group,
                    keys: 'mod+.',
                    keywords: 'stop',
                    action: true,
                    run: () => tab.cancel(),
                },
            ];
        }
        return [
            {
                title: 'Run query',
                group,
                keys: 'mod+Enter',
                keywords: 'execute',
                action: true,
                run: () => this.editor().runCurrent(),
            },
            {
                title: 'Run the whole script',
                group,
                keys: 'mod+shift+Enter',
                keywords: 'execute all',
                action: true,
                run: () => this.editor().runAll(),
            },
            find,
        ];
    }
}
