import { keysOf } from './command.service';

const press = (key: string, options: KeyboardEventInit = {}) =>
    keysOf(new KeyboardEvent('keydown', { key, ...options }));

describe('keysOf', () => {
    it('names keys the way commands do', () => {
        expect(press('K', { metaKey: true, shiftKey: true })).toBe('mod+shift+k');
        expect(press('k', { ctrlKey: true })).toBe('mod+k');
        expect(press('Enter', { metaKey: true })).toBe('mod+Enter');
    });

    it('ignores the Shift a symbol needs anyway', () => {
        expect(press('?', { shiftKey: true })).toBe('?');
    });

    it('reads digits by their place, as Czech keyboards write letters there', () => {
        expect(press('ě', { code: 'Digit2' })).toBe('2');
    });
});
