import type { PlanStep, QueryPlan } from '@tauri-bindings';
import { plural } from './names';

/** Reading a lot is only a problem when most of it is thrown away. */
const MANY = 10_000;
const KEPT_ENOUGH = 0.1;
const SLOW_MS = 1000;

export interface Verdict {
    text: string;
    isProblem: boolean;
}

export const keptBy = (step: PlanStep) => step.rows ?? step.expectedRows;

export function isWasteful(step: PlanStep): boolean {
    const [read, kept] = [step.rowsRead, keptBy(step)];
    if (read === null || read < MANY) return false;
    return kept === null ? step.wholeTable : kept / read < KEPT_ENOUGH;
}

/** The step that reads the most in vain. */
export function worstStep({ steps }: QueryPlan): PlanStep | undefined {
    return steps.filter(isWasteful).toSorted((a, b) => (b.rowsRead ?? 0) - (a.rowsRead ?? 0))[0];
}

/** The plan in one sentence. */
export function verdictOf(plan: QueryPlan): Verdict {
    const worst = worstStep(plan);
    if (worst) {
        // An estimate does not know that a limit may stop it early.
        const does = (verb: string) => (plan.measured ? `${verb}s` : `May ${verb.toLowerCase()}`);
        const read = worst.rowsRead ?? 0;
        const work = worst.table
            ? `${does('Read')} ${plural(read, 'row')} of ${worst.table}`
            : `${does('Compare')} ${plural(read, 'pair')} of rows`;
        const kept = keptBy(worst);
        const text = `${work} to ${kept === null ? 'find the right ones' : `keep ${count(kept)}`}`;
        return { text, isProblem: true };
    }
    const slowest = plan.steps.toSorted((a, b) => (b.ownMs ?? 0) - (a.ownMs ?? 0))[0];
    if (slowest && (plan.elapsedMs ?? 0) >= SLOW_MS) {
        return { text: `No rows are read in vain. Most time goes to: ${titleOf(slowest)}`, isProblem: false };
    }
    const good = plan.measured ? 'No problem here' : 'Looks fine';
    const whole = plan.steps.filter(step => step.wholeTable);
    const unknown = whole.find(step => step.rowsRead === null);
    if (unknown) return { text: `Reads all of ${unknown.table}, which has an unknown size`, isProblem: false };
    const largest = whole.toSorted((a, b) => (b.rowsRead ?? 0) - (a.rowsRead ?? 0))[0];
    if (largest && (largest.rowsRead ?? 0) < MANY) {
        const text = `${good}. Only ${plural(largest.rowsRead ?? 0, 'row')} of ${largest.table} are read`;
        return { text, isProblem: false };
    }
    // An estimate does not say how soon a limit stops the reading.
    const mayStop = !plan.measured && plan.steps.some(step => step.name === 'Limit');
    if (largest && !mayStop) {
        return { text: `${good}. The query needs a large part of ${largest.table} anyway`, isProblem: false };
    }
    const usesIndex = !whole.length && plan.steps.some(step => step.table);
    return { text: usesIndex ? `${good}. Every table is read through an index` : good, isProblem: false };
}

export const titleOf = (step: PlanStep) => [step.name, step.target].filter(Boolean).join(' ');

export function count(rows: number | null): string {
    return rows === null ? '' : Math.round(rows).toLocaleString('en-US');
}
