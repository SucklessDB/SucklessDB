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
    untracked,
} from '@angular/core';
import {
    acceptCompletion,
    autocompletion,
    closeBrackets,
    closeBracketsKeymap,
    closeCompletion,
    completionStatus,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyField, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { sql } from '@codemirror/lang-sql';
import { syntaxHighlighting } from '@codemirror/language';
import { closeSearchPanel, openSearchPanel } from '@codemirror/search';
import { Compartment, EditorState, type Extension, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap } from '@codemirror/view';
import type { Catalog, DatabaseType } from '@tauri-bindings';
import { DIALECTS, SQL_COLORS, statementAt, statementsIn } from '@/components/sql-code/sql-language';
import type { Statement } from '@/models/query-tab';
import { SEARCH } from './search-panel';

const THEME = EditorView.theme(
    {
        '&': { height: '100%', fontSize: '14px', backgroundColor: 'transparent' },
        '&.cm-focused': { outline: 'none' },
        '.cm-content': { padding: '12px 0', fontFamily: 'var(--font-mono)', caretColor: 'var(--color-primary)' },
        '.cm-line': { padding: '0 14px', lineHeight: '21px' },
        '.cm-cursor': { borderLeftColor: 'var(--color-primary)', borderLeftWidth: '2px' },
        '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
            backgroundColor: 'color-mix(in oklab, var(--color-info) 30%, transparent)',
        },
        '.cm-statement': {
            backgroundColor: 'color-mix(in oklab, var(--color-primary) 10%, transparent)',
            borderRadius: '2px',
        },
        '.cm-panels': { backgroundColor: 'transparent', color: 'inherit' },
        '.cm-panels-top': { borderBottom: '1px solid color-mix(in oklab, var(--color-base-content) 10%, transparent)' },
        '.cm-searchMatch': { backgroundColor: 'color-mix(in oklab, var(--color-warning) 25%, transparent)' },
        '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in oklab, var(--color-warning) 50%, transparent)' },
        '.cm-error': { textDecoration: 'underline wavy var(--color-error)', textUnderlineOffset: '4px' },
        '.cm-tooltip': {
            backgroundColor: 'var(--color-base-300)',
            border: '1px solid var(--color-neutral)',
            borderRadius: 'var(--radius-field)',
        },
        '.cm-tooltip.cm-tooltip-autocomplete > ul': {
            fontFamily: 'var(--font-mono)',
            fontSize: '13px',
            maxHeight: '15em',
        },
        '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 8px' },
        '.cm-tooltip-autocomplete ul li[aria-selected]': {
            backgroundColor: 'color-mix(in oklab, var(--color-primary) 25%, transparent)',
            color: 'inherit',
        },
    },
    { dark: true },
);

/** Shows which statement Cmd+Enter would run, when there is more than one. */
const CURRENT_STATEMENT = EditorView.decorations.compute(['doc', 'selection'], state => {
    if (!state.selection.main.empty || statementsIn(state).length < 2) return Decoration.none;
    const statement = statementAt(state, state.selection.main.head);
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
            const position = effect.value;
            if (position === undefined || position >= transaction.state.doc.length) return Decoration.none;
            const word = transaction.state.wordAt(position) ?? { from: position, to: position + 1 };
            return Decoration.set(Decoration.mark({ class: 'cm-error' }).range(word.from, word.to));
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

    public readonly sql = model.required<string>();
    public readonly dialect = input.required<DatabaseType>();
    /** Completes table and column names. */
    public readonly catalog = input<Catalog>();
    public readonly errorAt = input<number>();
    /** What the previous editor of this text left behind, so undo reaches past a tab switch. */
    public readonly memory = input<unknown>();
    public readonly remembered = output<unknown>();
    /** Cmd+Enter: the selection, or the statement under the cursor. With Shift everything. */
    public readonly run = output<Statement[]>();
    public readonly left = output<void>();

    private readonly language = new Compartment();
    private view?: EditorView;
    private focusWhenReady = false;

    constructor() {
        const destroyRef = inject(DestroyRef);
        afterNextRender(() => {
            const view = new EditorView({ state: this.createState(), parent: this.host });
            this.view = view;
            if (this.focusWhenReady) view.focus();
            destroyRef.onDestroy(() => view.destroy());
        });
        destroyRef.onDestroy(() => {
            if (this.view) this.remembered.emit(this.view.state.toJSON({ history: historyField }));
        });
        effect(() => {
            const language = this.createLanguage();
            this.view?.dispatch({ effects: this.language.reconfigure(language) });
        });
        effect(() => {
            const position = this.errorAt();
            this.view?.dispatch({ effects: setError.of(position) });
        });
        // Text set from outside, such as by cancelling an edit.
        effect(() => {
            const text = this.sql();
            const view = this.view;
            if (view && text !== view.state.doc.toString()) {
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
            }
        });
    }

    public focus() {
        if (this.view) this.view.focus();
        else this.focusWhenReady = true;
    }

    public find() {
        if (this.view) openSearchPanel(this.view);
    }

    public statements(): Statement[] {
        return this.view ? statementsIn(this.view.state) : [];
    }

    public runCurrent() {
        if (!this.view) return;
        closeCompletion(this.view);
        const { state } = this.view;
        const { from, to, empty, head } = state.selection.main;
        const current = statementAt(state, head);
        this.run.emit(empty ? (current ? [current] : []) : statementsIn(state, from, to));
    }

    public runAll() {
        if (this.view) closeCompletion(this.view);
        this.run.emit(this.statements());
    }

    private createState(): EditorState {
        const extensions = this.extensions();
        const memory = this.memory() as { doc?: string } | undefined;
        if (memory?.doc === this.sql()) return EditorState.fromJSON(memory, { extensions }, { history: historyField });
        const text = untracked(this.sql);
        return EditorState.create({ doc: text, selection: { anchor: text.length }, extensions });
    }

    private extensions(): Extension {
        const act = (run: () => void) => () => {
            run();
            return true;
        };
        return [
            // First, so nothing below takes these keys.
            keymap.of([
                { key: 'Mod-Enter', run: act(() => this.runCurrent()), shift: act(() => this.runAll()) },
                {
                    key: 'Escape',
                    run: view => {
                        if (completionStatus(view.state)) return false;
                        if (closeSearchPanel(view)) return true;
                        this.left.emit();
                        return true;
                    },
                },
                { key: 'Tab', run: view => acceptCompletion(view) || indentMore(view), shift: indentLess },
            ]),
            history(),
            drawSelection(),
            closeBrackets(),
            autocompletion({ icons: false }),
            SEARCH,
            keymap.of([...closeBracketsKeymap, ...historyKeymap, ...defaultKeymap]),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ 'aria-label': 'SQL' }),
            EditorView.updateListener.of(update => update.docChanged && this.sql.set(update.state.doc.toString())),
            syntaxHighlighting(SQL_COLORS),
            THEME,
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
