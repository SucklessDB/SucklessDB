import type { GridData } from '@/models/grid';

/** One character of the 13px monospace font. */
const CHARACTER = 7.85;
const PADDING = 27;
const SAMPLE = 100;
export const MIN_WIDTH = 48;
const MAX_START = 340;
const MAX_FIT = 900;

/** Wide enough for the header and the first rows, so columns do not move while scrolling. */
export function startingWidths(data: GridData): number[] {
    return data.columns().map((_, column) => Math.min(MAX_START, contentWidth(data, column)));
}

/** Wide enough to read everything that is loaded. */
export function fittingWidth(data: GridData, column: number): number {
    return Math.min(MAX_FIT, contentWidth(data, column, data.rowCount()));
}

function contentWidth(data: GridData, column: number, sample = SAMPLE): number {
    const { name, typeName } = data.columns()[column];
    let longest = name.length + typeName.length + 2;
    for (let row = 0; row < Math.min(sample, data.rowCount()); row++) {
        longest = Math.max(longest, data.row(row).cells[column]?.length ?? 0);
    }
    return Math.max(MIN_WIDTH, Math.ceil(longest * CHARACTER) + PADDING);
}
