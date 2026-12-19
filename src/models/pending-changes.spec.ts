import { PendingChanges } from './pending-changes';

const ORDERS = { schema: 'public', name: 'orders' };
const KEY = '["1"]';

describe('PendingChanges', () => {
    let changes: PendingChanges;
    beforeEach(() => {
        changes = new PendingChanges();
    });

    it('remembers the first old value over more edits', () => {
        changes.setCell(ORDERS, KEY, 'note', 'a', 'b');
        changes.setCell(ORDERS, KEY, 'note', 'b', 'c');
        expect(changes.list()).toEqual([
            {
                relation: ORDERS,
                rows: [{ kind: 'update', key: ['1'], cells: [{ column: 'note', old: 'a', new: 'c' }] }],
            },
        ]);
    });

    it('forgets an edit that returns to the saved value', () => {
        changes.setCell(ORDERS, KEY, 'note', null, 'b');
        changes.setCell(ORDERS, KEY, 'note', 'b', null);
        expect(changes.count()).toBe(0);
        expect(changes.touches(ORDERS)).toBeFalse();
    });

    it('does not update a row that will be deleted', () => {
        changes.setCell(ORDERS, KEY, 'note', 'a', 'b');
        changes.toggleDeleted(ORDERS, [KEY], []);
        expect(changes.list()[0].rows).toEqual([{ kind: 'delete', key: ['1'] }]);
        changes.toggleDeleted(ORDERS, [KEY], []);
        expect(changes.list()[0].rows[0].kind).toBe('update');
    });

    it('writes new rows in the order they were added', () => {
        changes.insert(ORDERS, { note: 'first' });
        changes.insert(ORDERS, { note: 'second' });
        expect(changes.inserted(ORDERS).map(row => row.values['note'])).toEqual(['second', 'first']);
        expect(changes.list()[0].rows).toEqual([
            { kind: 'insert', values: [{ column: 'note', value: 'first' }] },
            { kind: 'insert', values: [{ column: 'note', value: 'second' }] },
        ]);
    });

    it('brings back what was discarded', () => {
        changes.setCell(ORDERS, KEY, 'note', 'a', 'b');
        changes.discard();
        expect(changes.count()).toBe(0);
        expect(changes.undo()).toBeTrue();
        expect(changes.count()).toBe(1);
    });

    it('undoes one step at a time', () => {
        changes.setCell(ORDERS, KEY, 'note', 'a', 'b');
        changes.insert(ORDERS);
        expect(changes.undo()).toBeTrue();
        expect(changes.count()).toBe(1);
        expect(changes.undo()).toBeTrue();
        expect(changes.undo()).toBeFalse();
    });
});
