import { condition } from './table-tab';

describe('condition', () => {
    it('quotes only what needs it', () => {
        expect(condition('customer_id', '12')).toBe('customer_id = 12');
        expect(condition('Order Date', '2026-01-02')).toBe('"Order Date" = 2026-01-02');
        expect(condition('note', "it's")).toBe("note = 'it''s'");
        expect(condition('a-b', null)).toBe('"a-b" is null');
    });
});
