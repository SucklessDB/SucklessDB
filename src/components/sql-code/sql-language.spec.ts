import { sql } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import { DIALECTS, statementAt, statementsIn } from './sql-language';

const stateOf = (doc: string) => EditorState.create({ doc, extensions: sql({ dialect: DIALECTS.PostgreSQL }) });
const split = (doc: string) => statementsIn(stateOf(doc)).map(s => s.sql);

describe('statementsIn', () => {
    it('splits at semicolons, but not inside of texts, comments and function bodies', () => {
        expect(split("select ';' ; select 2 -- a;b\n; ")).toEqual(["select ';'", 'select 2 -- a;b']);
        const body = 'create function f() returns int language sql as $$ select 1; select 2; $$';
        expect(split(`${body}; select 3`)).toEqual([body, 'select 3']);
        const tagged = body.replaceAll('$$', '$body$');
        expect(split(`${tagged}; select 3`)).toEqual([tagged, 'select 3']);
    });

    it('finds all of them in a long script', () => {
        const script = "insert into orders values (1, 'some longer text');\n".repeat(20_000);
        expect(split(script).length).toBe(20_000);
    });

    it('cuts a selection', () => {
        expect(statementsIn(stateOf('select 1; select 2'), 0, 8).map(s => s.sql)).toEqual(['select 1']);
    });
});

it('finds the statement under the cursor', () => {
    const all = statementsIn(stateOf('select 1;\n\nselect 2;'));
    expect(statementAt(all, 3)?.sql).toBe('select 1');
    expect(statementAt(all, 10)?.sql).toBe('select 1');
    expect(statementAt(all, 20)).toEqual({ sql: 'select 2', offset: 11 });
});
