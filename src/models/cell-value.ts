import type { Column, ValueKind } from '@tauri-bindings';
import type { Cell } from './pending-changes';

export type ParsedCell = { value: Cell } | { error: string };

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const SPECIAL_NUMBER = /^([+-]?infinity|nan)$/i;

/**
 * Turns typed text into a value. Values stay text, so a long number loses no digits.
 * Emptying a field means an empty string for text and NULL for everything else.
 */
export function parseCell(
    typed: string,
    current: Cell,
    column: Pick<Column, 'name' | 'kind' | 'nullable'>,
): ParsedCell {
    // A text area turns every line end into \n, which alone is not an edit.
    const windowsLines = current?.includes('\r\n') ?? false;
    const text = windowsLines ? typed.replace(/\r?\n/g, '\r\n') : typed;
    if (text === (current ?? '')) return { value: current };
    if (column.kind === 'text') return { value: text };

    const trimmed = text.trim();
    if (!trimmed) return column.nullable ? { value: null } : { error: `${column.name} cannot be empty` };
    return check(column.kind, trimmed)
        ? { value: trimmed }
        : { error: `${column.name} must be ${EXPECTED[column.kind]}` };
}

const EXPECTED: Record<ValueKind, string> = {
    number: 'a number',
    boolean: 'true or false',
    json: 'valid JSON',
    temporal: 'a date or time',
    binary: 'binary',
    text: 'text',
};

function check(kind: ValueKind, text: string): boolean {
    if (kind === 'number') return NUMBER.test(text) || SPECIAL_NUMBER.test(text);
    if (kind === 'boolean') return /^(true|false)$/.test(text);
    if (kind === 'json') return isJson(text);
    // Servers accept more date formats than can be listed here, and they reject the wrong ones.
    return true;
}

function isJson(text: string): boolean {
    try {
        JSON.parse(text);
        return true;
    } catch {
        return false;
    }
}

/** What a cell can be set to, when the choices are known. */
export function choicesOf(column: Pick<Column, 'kind' | 'options'>): readonly string[] {
    return column.kind === 'boolean' ? ['true', 'false'] : column.options;
}
