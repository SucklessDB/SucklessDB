import type { ValueKind } from '@tauri-bindings';
import { parseCell } from './cell-value';

const column = (kind: ValueKind, nullable = true) => ({ name: 'field', kind, nullable });

describe('parseCell', () => {
    it('keeps every digit of a number', () => {
        expect(parseCell(' 12345678901234567890.10 ', '1', column('number'))).toEqual({
            value: '12345678901234567890.10',
        });
    });

    it('refuses what the type cannot hold', () => {
        expect(parseCell('abc', '1', column('number'))).toEqual({ error: 'field must be a number' });
        expect(parseCell('{a}', null, column('json'))).toEqual({ error: 'field must be valid JSON' });
        expect(parseCell('yes', 'true', column('boolean'))).toEqual({ error: 'field must be true or false' });
    });

    it('empties text to an empty string and other types to NULL', () => {
        expect(parseCell('', 'a', column('text'))).toEqual({ value: '' });
        expect(parseCell('', '1', column('number'))).toEqual({ value: null });
        expect(parseCell('', '1', column('number', false))).toEqual({ error: 'field cannot be empty' });
    });

    it('does not turn an untouched NULL into an empty string', () => {
        expect(parseCell('', null, column('text'))).toEqual({ value: null });
    });

    it('keeps Windows line ends', () => {
        expect(parseCell('a\nb', 'a\r\nb', column('text'))).toEqual({ value: 'a\r\nb' });
        expect(parseCell('a\nc', 'a\r\nb', column('text'))).toEqual({ value: 'a\r\nc' });
    });
});
