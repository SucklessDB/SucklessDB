import {
    afterNextRender,
    ChangeDetectionStrategy,
    Component,
    DestroyRef,
    ElementRef,
    effect,
    inject,
    input,
    model,
    output,
    signal,
    untracked,
} from '@angular/core';
import { autocompletion, closeCompletion } from '@codemirror/autocomplete';
import { historyField } from '@codemirror/commands';
import { sql } from '@codemirror/lang-sql';
import { syntaxHighlighting } from '@codemirror/language';
import { openSearchPanel } from '@codemirror/search';
import { Compartment, EditorState, type Extension, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import type { Catalog, DatabaseType } from '@tauri-bindings';
import { DIALECTS, SQL_COLORS, statementAt, statementsIn } from '@/components/sql-code/sql-language';
import type { EditorMemory, Statement } from '@/models/query-tab';
import { CommandService } from '@/services/command.service';
import { editorSetup, errorMark } from './editor-setup';

/** Shows which statement Cmd+Enter would run, when there is more than one. */
const CURRENT_STATEMENT = EditorView.decorations.compute(['doc', 'selection'], state => {
    if (!state.selection.main.empty) return Decoration.none;
    const statements = statementsIn(state);
    const statement = statements.length > 1 ? statementAt(statements, state.selection.main.head) : undefined;
    if (!statement) return Decoration.none;
    const { offset, sql } = statement;
    return Decoration.set(Decoration.mark({ class: 'cm-statement' }).range(offset, offset + sql.length));
});

const setError = StateEffect.define<number | undefined>();
/** Underlines the word the database complained about, until the text changes. */
const ERROR = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(marks, transaction) {
        for (const effect of transaction.effects) {
            if (!effect.is(setError)) continue;
            return errorMark(transaction.state, effect.value);
        }
        return transaction.docChanged ? Decoration.none : marks;
    },
    provide: field => EditorView.decorations.from(field),
});

@Component({
    selector: 'sdb-sql-editor',
    template: '',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'block min-h-0 overflow-hidden focus-within:shadow-[inset_2px_0_var(--color-primary)]' },
})
export class SqlEditorComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly commands = inject(CommandService);

    public readonly sql = model.required<string>();
    public readonly dialect = input.required<DatabaseType>();
    /** Completes table and column names. */
    public readonly catalog = input<Catalog>();
    public readonly errorAt = input<number>();
    /** What the previous editor of this text left behind, so undo reaches past a tab switch. */
    public readonly memory = input<EditorMemory>();
    /** The selection, the statement under the cursor, or everything. */
    public readonly run = output<Statement[]>();
    public readonly left = output<void>();

    private readonly language = new Compartment();
    /** A signal, as what has to be shown can be there sooner than the editor. */
    private readonly view = signal<EditorView | undefined>(undefined);
    private focusWhenReady = false;

    constructor() {
        const destroyRef = inject(DestroyRef);
        afterNextRender(() => {
            const view = new EditorView({ state: this.createState(), parent: this.host });
            this.view.set(view);
            if (this.focusWhenReady) view.focus();
            destroyRef.onDestroy(() => view.destroy());
        });
        destroyRef.onDestroy(() => {
            const [memory, view] = [this.memory(), this.view()];
            if (view && memory) memory.state = view.state.toJSON({ history: historyField });
        });
        effect(() => {
            const language = this.createLanguage();
            this.view()?.dispatch({ effects: this.language.reconfigure(language) });
        });
        effect(() => {
            const position = this.errorAt();
            this.view()?.dispatch({ effects: setError.of(position) });
        });
        // Text set from outside, such as by cancelling an edit.
        effect(() => {
            const text = this.sql();
            const view = this.view();
            if (view && text !== view.state.doc.toString()) {
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
            }
        });
    }

    public focus() {
        const view = untracked(this.view);
        if (view) view.focus();
        else this.focusWhenReady = true;
    }

    public find() {
        const view = this.view();
        if (view) openSearchPanel(view);
    }

    public statements(): Statement[] {
        const view = this.view();
        return view ? statementsIn(view.state) : [];
    }

    public runCurrent() {
        this.run.emit(this.current());
    }

    /** The selection, or the statement under the cursor. */
    public current(): Statement[] {
        const view = this.view();
        if (!view) return [];
        closeCompletion(view);
        const { state } = view;
        const { from, to, empty, head } = state.selection.main;
        const current = statementAt(statementsIn(state), head);
        return empty ? (current ? [current] : []) : statementsIn(state, from, to);
    }

    public runAll() {
        const view = this.view();
        if (view) closeCompletion(view);
        this.run.emit(this.statements());
    }

    private createState(): EditorState {
        const extensions = this.extensions();
        const memory = this.memory()?.state as { doc?: string } | undefined;
        if (memory?.doc === this.sql()) return EditorState.fromJSON(memory, { extensions }, { history: historyField });
        const text = untracked(this.sql);
        return EditorState.create({ doc: text, selection: { anchor: text.length }, extensions });
    }

    private extensions(): Extension {
        return [
            editorSetup({ label: 'SQL', commands: this.commands, leave: () => this.left.emit() }),
            autocompletion({ icons: false }),
            EditorView.updateListener.of(update => update.docChanged && this.sql.set(update.state.doc.toString())),
            syntaxHighlighting(SQL_COLORS),
            CURRENT_STATEMENT,
            ERROR,
            this.language.of(this.createLanguage()),
        ];
    }

    private createLanguage(): Extension {
        const catalog = this.catalog();
        const schema: Record<string, Record<string, string[]>> = {};
        for (const { name, columns } of catalog?.relations ?? []) {
            schema[name.schema] ??= {};
            schema[name.schema][name.name] = columns.map(c => c.name);
        }
        return sql({ dialect: DIALECTS[this.dialect()], schema, defaultSchema: catalog?.defaultSchema });
    }
}
