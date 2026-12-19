import { acceptCompletion, closeBrackets, closeBracketsKeymap, completionStatus } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { closeSearchPanel } from '@codemirror/search';
import { type Extension, Prec } from '@codemirror/state';
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap } from '@codemirror/view';
import type { CommandService } from '@/services/command.service';
import { IS_MAC } from '@/services/platform';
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

interface EditorOptions {
    label: string;
    commands: CommandService;
    /** Escape, when there is nothing to close in the editor itself. */
    leave: () => void;
}

/** What every editor in the app has: the look, undo, search and the keyboard. */
export function editorSetup({ label, commands, leave }: EditorOptions): Extension {
    return [
        // Shortcuts of the app come first. Ctrl on macOS stays with the text: Ctrl+E is the end of the line.
        Prec.highest(
            EditorView.domEventHandlers({
                keydown: event => !(IS_MAC && event.ctrlKey && !event.metaKey) && commands.runShortcut(event),
            }),
        ),
        keymap.of([
            {
                key: 'Escape',
                run: view => {
                    if (completionStatus(view.state)) return false;
                    if (!closeSearchPanel(view)) leave();
                    return true;
                },
            },
            { key: 'Tab', run: view => acceptCompletion(view) || indentMore(view), shift: indentLess },
        ]),
        history(),
        drawSelection(),
        closeBrackets(),
        SEARCH,
        keymap.of([...closeBracketsKeymap, ...historyKeymap, ...defaultKeymap]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label }),
        THEME,
    ];
}

/** Underlines the word at a position, or the character when there is no word. */
export function errorMark(view: EditorView['state'], position: number | undefined): DecorationSet {
    const end = view.doc.length;
    if (position === undefined || !end) return Decoration.none;
    const at = Math.min(position, end - 1);
    const word = view.wordAt(at) ?? view.wordAt(at + 1) ?? { from: at, to: at + 1 };
    return Decoration.set(Decoration.mark({ class: 'cm-error' }).range(word.from, word.to));
}
