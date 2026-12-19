import type { Catalog, ObjectRef } from '@tauri-bindings';
import { displayName } from '@/models/names';
import type { OpenDatabase } from '@/models/open-database';
import type { TemplateKind } from '@/models/templates';
import type { Session } from '@/services/workspace.service';

export type SectionKey = 'database' | 'table' | TemplateKind;

/** Headings are rows too, so a section can be folded from the keyboard. */
export interface SectionRow {
    kind: 'section';
    section: SectionKey;
    title: string;
    count: number;
    open: boolean;
}

export interface ItemRow {
    kind: 'item';
    section: SectionKey;
    name: string;
    detail: string;
    /** Left out for a database. */
    object?: ObjectRef;
}

export type SidebarRow = SectionRow | ItemRow;

const TITLES: Record<SectionKey, string> = {
    database: 'Databases',
    table: 'Tables',
    view: 'Views',
    function: 'Functions',
    procedure: 'Procedures',
    trigger: 'Triggers',
};
/** With more databases than this the list starts folded once one is open. */
const FEW_DATABASES = 8;
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact' });

export function sidebarRows(
    session: Session,
    database: OpenDatabase | undefined,
    opened: Record<string, boolean>,
): SidebarRow[] {
    const names = session.info.databases;
    const isOpen = (section: SectionKey, usually: boolean) => opened[section] ?? usually;
    const rows: SidebarRow[] = [];
    const add = (section: SectionKey, open: boolean, items: ItemRow[]) =>
        rows.push(
            { kind: 'section', section, title: TITLES[section], count: items.length, open },
            ...(open ? items : []),
        );

    if (names.length > 1 || !database) {
        add(
            'database',
            !database || isOpen('database', names.length <= FEW_DATABASES),
            names.map(name => databaseRow(session, name)),
        );
    }
    const catalog = database?.catalog();
    if (!catalog) return rows;
    for (const [section, items] of Object.entries(objectRows(catalog)) as [SectionKey, ItemRow[]][]) {
        add(section, isOpen(section, section === 'table'), items);
    }
    return rows;
}

function databaseRow(session: Session, name: string): ItemRow {
    const unsaved = session.open[name]?.changes.count() ?? 0;
    return { kind: 'item', section: 'database', name, detail: unsaved ? `${unsaved} unsaved` : '' };
}

function objectRows(catalog: Catalog): Record<Exclude<SectionKey, 'database'>, ItemRow[]> {
    const rows: Record<Exclude<SectionKey, 'database'>, ItemRow[]> = {
        table: [],
        view: [],
        function: [],
        procedure: [],
        trigger: [],
    };
    for (const { name, kind, estimatedRows } of catalog.relations) {
        const label = displayName(name, catalog);
        if (kind === 'table') {
            const detail = estimatedRows === null ? '' : COMPACT.format(estimatedRows);
            rows.table.push({ kind: 'item', section: 'table', name: label, detail, object: { kind: 'table', name } });
        } else {
            const object: ObjectRef = { kind: 'view', name, materialized: kind === 'materializedView' };
            rows.view.push({ kind: 'item', section: 'view', name: label, detail: '', object });
        }
    }
    for (const { name, kind, arguments: args, returns } of catalog.routines) {
        const object: ObjectRef = { kind: 'routine', name, routine: kind, arguments: args };
        rows[kind].push({
            kind: 'item',
            section: kind,
            name: displayName(name, catalog),
            detail: returns ?? '',
            object,
        });
    }
    for (const { name, table } of catalog.triggers) {
        const object: ObjectRef = { kind: 'trigger', name, table };
        rows.trigger.push({ kind: 'item', section: 'trigger', name, detail: displayName(table, catalog), object });
    }
    return rows;
}
