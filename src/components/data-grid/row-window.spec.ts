import { topOf, windowAt } from './row-window';

const LAYOUT = { rowHeight: 30, rowCount: 1000, panelRow: undefined, panelHeight: 0 };

describe('windowAt', () => {
    it('covers the screen, and the spacers make up for the rest', () => {
        const { first, last, above, below } = windowAt(15_000, 600, LAYOUT);
        expect(first).toBeLessThanOrEqual(500);
        expect(last).toBeGreaterThanOrEqual(520);
        expect(above + (last - first) * 30 + below).toBe(30_000);
    });

    it('stays inside of the table', () => {
        expect(windowAt(0, 600, LAYOUT).first).toBe(0);
        expect(windowAt(1e6, 600, LAYOUT).last).toBe(1000);
        expect(windowAt(0, 600, { ...LAYOUT, rowCount: 0 })).toEqual({ first: 0, last: 0, above: 0, below: 0 });
    });

    it('counts with the panel under a row', () => {
        const layout = { ...LAYOUT, panelRow: 10, panelHeight: 5000 };
        expect(topOf(10, layout)).toBe(300);
        expect(topOf(11, layout)).toBe(5330);
        // In the middle of the panel its row still has to be rendered.
        const { first, last } = windowAt(2000, 600, layout);
        expect(first <= 10 && last > 10).toBeTrue();
    });
});
