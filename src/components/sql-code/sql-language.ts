import { MySQL, PostgreSQL, type SQLDialect } from '@codemirror/lang-sql';
import { ensureSyntaxTree, HighlightStyle, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { tags } from '@lezer/highlight';
import type { DatabaseType } from '@tauri-bindings';
import type { Statement } from '@/models/query-tab';

export const DIALECTS: Record<DatabaseType, SQLDialect> = { PostgreSQL, MySQL };

/** Colours of SQL in the editor and in read-only code. */
export const SQL_COLORS = HighlightStyle.define([
    { tag: tags.keyword, color: 'var(--color-info)' },
    { tag: [tags.string, tags.special(tags.string)], color: 'var(--color-warning)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--color-primary)' },
    { tag: tags.comment, color: 'color-mix(in oklab, var(--color-base-content) 50%, transparent)' },
]);

/** The editor parses long texts bit by bit, but a script must never run only up to where it got. */
const PARSE_TIMEOUT = 5000;

/** Statements between two positions, without their semicolons. The parser knows strings and comments. */
export function statementsIn(state: EditorState, from = 0, to = state.doc.length): Statement[] {
    const statements: Statement[] = [];
    const tree = ensureSyntaxTree(state, state.doc.length, PARSE_TIMEOUT) ?? syntaxTree(state);
    for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
        if (node.name !== 'Statement') continue;
        const [start, end] = [Math.max(node.from, from), Math.min(node.to, to)];
        const sql = state.sliceDoc(start, end).replace(/;\s*$/, '').trimEnd();
        if (end > start && sql.trim()) statements.push({ sql, offset: start });
    }
    return statements;
}

/** The statement the cursor is in, or the one before it. */
export function statementAt(state: EditorState, position: number): Statement | undefined {
    const all = statementsIn(state);
    return all.findLast(s => s.offset <= position) ?? all[0];
}
