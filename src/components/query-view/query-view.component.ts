import {
    ChangeDetectionStrategy,
    Component,
    computed,
    DestroyRef,
    inject,
    input,
    signal,
    viewChild,
} from '@angular/core';
import { ConfirmSqlComponent } from '@/components/confirm-sql/confirm-sql.component';
import { DataGridComponent } from '@/components/data-grid/data-grid.component';
import { PlanViewComponent } from '@/components/plan-view/plan-view.component';
import { SqlEditorComponent } from '@/components/sql-editor/sql-editor.component';
import { plural } from '@/models/names';
import type { QueryRun, QueryTab, Statement } from '@/models/query-tab';
import { summary, writes } from '@/models/sql';
import { type Command, CommandService } from '@/services/command.service';
import { FocusService } from '@/services/focus.service';
import { SettingsService } from '@/services/settings.service';
import { DurationPipe } from '@/ui-utils/duration/duration.pipe';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';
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
        PlanViewComponent,
        ResizeHandleComponent,
        ShortcutPipe,
        SqlEditorComponent,
    ],
    host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class QueryViewComponent {
    private readonly commands = inject(CommandService);
    protected readonly focus = inject(FocusService);
    protected readonly settings = inject(SettingsService);
    public readonly tab = input.required<QueryTab>();

    private readonly editor = viewChild.required(SqlEditorComponent);
    private readonly grid = viewChild(DataGridComponent);
    private readonly plan = viewChild(PlanViewComponent);
    private readonly destroyRef = inject(DestroyRef);

    protected readonly summary = summary;
    protected readonly plural = plural;
    protected readonly stoppedEarly = computed(
        () => !this.tab().runningId() && this.tab().runs().length !== this.tab().planned(),
    );
    /** Statements that write to production, waiting for a confirmation. */
    protected readonly asking = signal<Statement[] | undefined>(undefined);
    protected readonly askingSql = computed(() => this.asking()?.map(s => s.sql));
    protected readonly errorAt = computed(() => {
        const explanation = this.tab().explanation();
        const run = this.tab().run();
        const position = explanation ? explanation.error?.position : run?.error()?.position;
        const { sql, offset } = explanation?.statement ?? run ?? {};
        if (sql === undefined || offset === undefined || position === undefined) return;
        // Once the statement is rewritten, the place means nothing.
        return this.tab().sql().startsWith(sql, offset) ? offset + position : undefined;
    });

    protected readonly explainHint = computed(() => {
        const keys = this.commands.shown('explainQuery', true);
        return keys ? `, or ${keys} to see how the database would do it` : '';
    });
    /** Why the plan was not measured. */
    protected readonly planNote = computed(() => {
        const explanation = this.tab().explanation();
        if (!explanation?.plan || explanation.plan.measured) return '';
        if (explanation.measure) return 'Estimate only. This server cannot measure a query.';
        if (writes(explanation.statement.sql)) return 'Estimate only. Queries that write are never run here.';
        const keys = this.commands.shown('explainQuery', true) || 'Explaining it';
        return `Estimate only, as this is production. ${keys} again runs the query and measures it.`;
    });

    protected readonly onEditorEntered = this.focus.register(
        'editor',
        () => this.editor().focus(),
        () => {
            if (this.tab().runningId()) return [{ keys: 'Esc', label: 'stop' }];
            return [
                { keys: this.commands.shown('runQuery', true), label: 'run' },
                { keys: this.commands.shown('runScript', true), label: 'run all' },
                { keys: this.commands.shown('explainQuery', true), label: 'explain' },
                this.grid() || this.plan()
                    ? { keys: 'Esc', label: this.plan() ? 'to the plan' : 'to results' }
                    : { keys: this.commands.shown('goToSidebar', true), label: 'to the sidebar' },
            ];
        },
    );
    protected readonly onGridEntered = this.focus.register(
        'main',
        () => (this.plan() ?? this.grid() ?? this.editor()).focus(),
        () =>
            this.plan()?.hints() ?? [
                { keys: 'Enter', label: 'to the query' },
                { keys: this.commands.shown('rowDetail'), label: 'row detail' },
                { keys: this.commands.shown('copy'), label: 'copy' },
            ],
    );

    constructor() {
        this.focus.focus('editor');
        this.commands.provide(() => this.ownCommands());
    }

    protected async run(statements: Statement[]) {
        const { database } = this.tab();
        if (database.confirmName() && statements.some(s => writes(s.sql))) this.asking.set(statements);
        else await this.execute(statements, false);
    }

    protected async confirm() {
        const statements = this.asking();
        this.asking.set(undefined);
        this.focus.focus('editor');
        if (statements) await this.execute(statements, true);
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
        else if (this.grid() || this.plan()) this.focus.focus('main');
    }

    /** Measuring runs the query, so production is asked for twice and writes are never measured. */
    protected async explain() {
        const tab = this.tab();
        const [statement] = this.editor().current();
        if (!statement || tab.runningId()) return;
        this.asking.set(undefined);
        const last = tab.explanation();
        const isAgain = !!last?.plan && last.statement.sql === statement.sql;
        const { isProduction } = tab.database.connection.config;
        await tab.explain(statement, !writes(statement.sql) && (!isProduction || isAgain));
        const isHere = !this.destroyRef.destroyed && this.focus.region() !== 'sidebar';
        if (isHere && tab.explanation()?.plan) this.focus.focus('main');
    }

    protected cut(run: QueryRun): string {
        const result = run.result();
        return result && result.total > result.rows.length
            ? `first ${result.rows.length.toLocaleString('en-US')} of `
            : '';
    }

    private async execute(statements: Statement[], confirmed: boolean) {
        const unconfirmed = await this.tab().execute(statements, confirmed);
        if (unconfirmed.length) this.asking.set([...unconfirmed]);
    }

    private ownCommands(): Command[] {
        const tab = this.tab();
        const group = tab.title();
        const find: Command = {
            title: 'Find in the query',
            group,
            shortcut: 'findInQuery',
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
                    shortcut: 'cancelQuery',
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
                shortcut: 'runQuery',
                keywords: 'execute',
                action: true,
                run: () => this.editor().runCurrent(),
            },
            {
                title: 'Run the whole script',
                group,
                shortcut: 'runScript',
                keywords: 'execute all',
                action: true,
                run: () => this.editor().runAll(),
            },
            {
                title: 'Explain query',
                group,
                shortcut: 'explainQuery',
                keywords: 'plan slow scan index analyze performance',
                action: true,
                run: () => this.explain(),
            },
            find,
        ];
    }
}
