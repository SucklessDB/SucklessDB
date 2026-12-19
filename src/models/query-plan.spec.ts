import type { PlanStep, QueryPlan } from '@tauri-bindings';
import { verdictOf, worstStep } from './query-plan';

const step = (change: Partial<PlanStep>): PlanStep => ({
    depth: 0,
    name: 'Full scan',
    target: 'orders',
    table: 'orders',
    wholeTable: true,
    condition: null,
    filter: null,
    expectedRows: null,
    rows: null,
    rowsRead: null,
    loops: 1,
    ownMs: 1,
    ...change,
});
const plan = (steps: PlanStep[], elapsedMs: number | null = 1): QueryPlan => ({
    steps,
    measured: elapsedMs !== null,
    elapsedMs,
    source: '',
});
const said = (...args: Parameters<typeof plan>) => verdictOf(plan(...args)).text;

describe('verdict on a plan', () => {
    it('points at the step that reads the most in vain', () => {
        const scan = step({ rows: 34, rowsRead: 1_200_000 });
        const all = plan([step({ table: 'users', rows: 1, rowsRead: 10_000 }), scan]);
        expect(worstStep(all)).toBe(scan);
        expect(verdictOf(all)).toEqual({ text: 'Reads 1,200,000 rows of orders to keep 34', isProblem: true });
        expect(said([step({ expectedRows: 34, rowsRead: 20_000 })], null)).toBe(
            'May read 20,000 rows of orders to keep 34',
        );
    });

    it('also notices an index that does not narrow much', () => {
        const index = step({ name: 'Index', wholeTable: false, rows: 2, rowsRead: 50_000 });
        expect(verdictOf(plan([index])).isProblem).toBeTrue();
    });

    it('notices a join that tries out every pair', () => {
        const join = step({ name: 'Join', target: '', table: null, wholeTable: false, rows: 310, rowsRead: 2_250_000 });
        expect(said([join, step({ rows: 1500, rowsRead: 1500 })])).toBe('Compares 2,250,000 pairs of rows to keep 310');
    });

    it('leaves reading of whole tables alone when it makes sense', () => {
        expect(said([step({ rows: 1, rowsRead: 320 })])).toContain('Only 320 rows of orders are read');
        expect(said([step({ rows: 900_000, rowsRead: 1_000_000 })])).toContain('needs a large part of orders');
        expect(said([step({ name: 'Index', wholeTable: false, rows: 1, rowsRead: 1 })])).toContain('through an index');
        expect(said([step({ expectedRows: 5 })], null)).toContain('unknown size');
    });

    it('says no more than it knows', () => {
        expect(verdictOf(plan([step({ rowsRead: 20_000 })], null))).toEqual({
            text: 'May read 20,000 rows of orders to find the right ones',
            isProblem: true,
        });
        const limit = step({ name: 'Limit', table: null, wholeTable: false });
        expect(said([limit, step({ expectedRows: 20_000, rowsRead: 20_000 })], null)).toBe('Looks fine');
    });

    it('does not call a slow query fine', () => {
        const sort = step({ name: 'Sort', target: 'by total', table: null, wholeTable: false, ownMs: 4000 });
        expect(said([sort, step({ rows: 9e5, rowsRead: 1e6 })], 5000)).toContain('Most time goes to: Sort by total');
    });
});
