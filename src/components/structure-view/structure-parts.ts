import type { Catalog, Column, ForeignKey, Index, Relation, SchemaChange } from '@tauri-bindings';
import { displayName, sameName } from '@/models/names';

export type PartKind = 'table' | 'column' | 'index' | 'foreignKey' | 'trigger';

/** One line of the structure. Without a name it is the line that adds another. */
export interface Part {
    kind: PartKind;
    /** Set on the first line of its kind. */
    heading?: string;
    name?: string;
    details: string[];
    column?: Column;
    index?: Index;
    foreignKey?: ForeignKey;
}

const HEADINGS: Record<PartKind, string> = {
    table: 'Table',
    column: 'Columns',
    index: 'Indexes',
    foreignKey: 'Foreign keys',
    trigger: 'Triggers',
};
export const PART_LABELS: Record<PartKind, string> = {
    table: 'table',
    column: 'column',
    index: 'index',
    foreignKey: 'foreign key',
    trigger: 'trigger',
};

export function partsOf(relation: Relation, catalog: Catalog): Part[] {
    const columns = relation.columns.map((column): Part => {
        const key = relation.foreignKeys.find(k => k.columns.length === 1 && k.columns[0] === column.name);
        const target = key ? `→ ${displayName(key.target, catalog)}` : '';
        return {
            kind: 'column',
            name: column.name,
            details: [
                column.typeName,
                column.nullable ? '' : 'not null',
                column.default ? `default ${column.default}` : column.generated ? 'automatic' : '',
                isPrimary(relation, column.name) ? 'primary key' : target,
            ],
            column,
        };
    });
    const indexes = relation.indexes.map(
        (index): Part => ({
            kind: 'index',
            name: index.name,
            details: [index.columns.join(', '), index.primary ? 'primary' : index.unique ? 'unique' : ''],
            index,
        }),
    );
    const foreignKeys = relation.foreignKeys.map((foreignKey): Part => {
        const { name, columns: from, target, targetColumns, onDelete } = foreignKey;
        const route = `${from.join(', ')} → ${displayName(target, catalog)} (${targetColumns.join(', ')})`;
        return {
            kind: 'foreignKey',
            name,
            details: [route, onDelete === 'no action' ? '' : `on delete ${onDelete}`],
            foreignKey,
        };
    });
    const triggers = catalog.triggers
        .filter(t => sameName(t.table, relation.name))
        .map(
            (t): Part => ({
                kind: 'trigger',
                name: t.name,
                details: [t.function ? `calls ${displayName(t.function, catalog)}` : ''],
            }),
        );

    const table: Part = { kind: 'table', name: relation.name.name, details: [] };
    const adding = (kind: PartKind): Part => ({ kind, details: [] });
    const groups = [
        [table],
        [...columns, adding('column')],
        [...indexes, adding('index')],
        [...foreignKeys, adding('foreignKey')],
        [...triggers, adding('trigger')],
    ];
    return groups.flatMap(group =>
        group.map((part, i) => (i === 0 ? { ...part, heading: HEADINGS[part.kind] } : part)),
    );
}

export function isPrimary(relation: Relation, column: string): boolean {
    return relation.indexes.some(i => i.primary && i.columns.includes(column));
}

/** The change that removes a part. Triggers and the table itself are dropped elsewhere. */
export function dropChange(relation: Relation, { kind, name }: Part): SchemaChange | undefined {
    const table = relation.name;
    if (!name) return;
    if (kind === 'column') return { kind: 'dropColumn', table, name };
    if (kind === 'index') return { kind: 'dropIndex', table, name };
    return kind === 'foreignKey' ? { kind: 'dropForeignKey', table, name } : undefined;
}
