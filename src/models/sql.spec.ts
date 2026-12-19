import { changesStructure, mayHideWrite, summary, writes } from './sql';

describe('writes', () => {
    const reading = [
        'select * from orders',
        '  -- a note\n/* and more */ (select 1)',
        'select * from orders for update',
        'with a as (select 1) select * from a',
        'explain select 1',
        'show tables',
        '-- nothing here',
    ];
    const writing = [
        'delete from orders',
        "-- don't\ndelete from orders where note = 'x'",
        '# note\nupdate orders set id = 1',
        '/*! delete from orders */',
        'with gone as (delete from orders returning *) select * from gone',
        'explain analyze update orders set id = 1',
        'select * into copy from orders',
        'call cleanup()',
        'vacuum',
    ];
    for (const sql of reading) it(`lets through: ${sql}`, () => expect(writes(sql)).toBeFalse());
    for (const sql of writing) it(`asks about: ${sql}`, () => expect(writes(sql)).toBeTrue());
});

it('tells what can call a function that writes', () => {
    expect(mayHideWrite("select setval('ids', 1)")).toBeTrue();
    // These would be refused or would start a transaction that cannot write.
    for (const sql of ['begin', 'set x = 1', 'show tables', 'delete from a']) expect(mayHideWrite(sql)).toBeFalse();
});

it('notices statements after which the sidebar is out of date', () => {
    expect(changesStructure("-- don't\ncreate table a (id int)")).toBeTrue();
    expect(changesStructure('select 1')).toBeFalse();
});

it('shortens a statement to one line', () => {
    expect(summary('select 1 -- one\n  from a')).toBe('select 1 from a');
});
