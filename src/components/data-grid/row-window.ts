/** Which rows are on screen. One row can have a panel of any height under it. */
export interface RowLayout {
    rowHeight: number;
    rowCount: number;
    panelRow: number | undefined;
    panelHeight: number;
}

export interface RowWindow {
    first: number;
    /** Exclusive. */
    last: number;
    above: number;
    below: number;
}

/** Rows rendered outside the visible part, so fast scrolling does not show gaps. */
const OVERSCAN = 12;

export function topOf(row: number, layout: RowLayout): number {
    const { panelRow, panelHeight, rowHeight } = layout;
    return row * rowHeight + (panelRow !== undefined && panelRow < row ? panelHeight : 0);
}

export function windowAt(scrollTop: number, viewport: number, layout: RowLayout): RowWindow {
    const first = Math.max(0, rowAt(scrollTop, layout) - OVERSCAN);
    const last = Math.min(layout.rowCount, rowAt(scrollTop + viewport, layout) + 1 + OVERSCAN);
    return { first, last, above: topOf(first, layout), below: topOf(layout.rowCount, layout) - topOf(last, layout) };
}

function rowAt(y: number, layout: RowLayout): number {
    const { panelRow, panelHeight, rowHeight } = layout;
    const plain = Math.floor(y / rowHeight);
    if (panelRow === undefined || plain <= panelRow) return plain;
    return Math.max(panelRow, Math.floor((y - panelHeight) / rowHeight));
}
