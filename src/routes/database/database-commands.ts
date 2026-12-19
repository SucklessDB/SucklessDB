import { displayName, findRelation, objectLabel, plural } from '@/models/names';
import type { OpenDatabase, Tab } from '@/models/open-database';
import { filterValue, type TableTab } from '@/models/table-tab';
import type { TemplateKind } from '@/models/templates';
import type { ClipboardService } from '@/services/clipboard.service';
import type { Command } from '@/services/command.service';
import type { FocusService } from '@/services/focus.service';

const TEMPLATE_KINDS: TemplateKind[] = ['view', 'function', 'procedure', 'trigger'];

/** Everything the palette offers inside a database: what is in it, then what can be done. */
export function databaseCommands(database: OpenDatabase, focus: FocusService, clipboard: ClipboardService): Command[] {
    const tab = database.active();
    return [
        ...objects(database, focus),
        ...openTabs(database),
        ...(tab?.kind === 'table' ? tableCommands(tab, focus, clipboard) : []),
        ...general(database, tab),
    ];
}

function objects(database: OpenDatabase, focus: FocusService): Command[] {
    const catalog = database.catalog();
    if (!catalog) return [];
    const open = (run: () => void) => () => {
        run();
        focus.focus('main');
    };
    const relations = catalog.relations.flatMap(({ name, kind }): Command[] => {
        const title = displayName(name, catalog);
        const isTable = kind === 'table';
        return [
            {
                title,
                group: isTable ? 'Tables' : 'Views',
                hint: isTable ? 'Table' : 'View',
                run: ({ newTab }) => open(() => database.openTable(name, { fresh: newTab }))(),
            },
            {
                title: `${title} ${isTable ? 'structure' : 'definition'}`,
                group: 'Structure',
                quiet: true,
                run: open(() => database.openTable(name, { view: 'structure' })),
            },
        ];
    });
    const routines = catalog.routines.map(({ name, kind, arguments: args }): Command => {
        const title = displayName(name, catalog);
        const isFunction = kind === 'function';
        return {
            title,
            group: isFunction ? 'Functions' : 'Procedures',
            hint: isFunction ? 'Function' : 'Procedure',
            run: open(() => database.openDefinition({ kind: 'routine', name, routine: kind, arguments: args }, title)),
        };
    });
    const triggers = catalog.triggers.map(
        ({ name, table }): Command => ({
            title: name,
            group: 'Triggers',
            hint: 'Trigger',
            keywords: table.name,
            run: open(() => database.openDefinition({ kind: 'trigger', name, table }, name)),
        }),
    );
    const byGroup = (a: Command, b: Command) => Number(a.group === 'Views') - Number(b.group === 'Views');
    return [...relations.sort(byGroup), ...routines, ...triggers];
}

/** Found by typing. Number keys reach the first nine. */
function openTabs(database: OpenDatabase): Command[] {
    const next = (title: string, keys: string, step: 1 | -1): Command => ({
        title,
        group: 'Commands',
        keys,
        quiet: true,
        run: () => {
            finishTyping();
            database.activateNext(step);
        },
    });
    const tabs = database.tabs().map((tab, i): Command => {
        const filter = tab.kind === 'table' ? tab.filter() : '';
        return {
            title: [tab.title(), filter].filter(Boolean).join(' '),
            group: 'Open tabs',
            hint: 'Open tab',
            quiet: true,
            keys: i < 9 ? String(i + 1) : undefined,
            keysWhileTyping: i < 9 ? `mod+${i + 1}` : undefined,
            run: () => {
                finishTyping();
                database.activate(tab);
            },
        };
    });
    if (tabs.length < 2) return tabs;
    return [
        ...tabs,
        next('Previous tab', 'mod+ArrowLeft', -1),
        next('Next tab', 'mod+ArrowRight', 1),
        next('Previous tab', 'ctrl+shift+Tab', -1),
        next('Next tab', 'ctrl+Tab', 1),
    ];
}

function tableCommands(tab: TableTab, focus: FocusService, clipboard: ClipboardService): Command[] {
    const { database } = tab;
    const group = tab.title();
    const action = true;
    const isTable = tab.isTable();
    const structure = isTable ? 'structure' : 'definition';
    if (tab.view() === 'structure') {
        return [{ title: 'Show data', group, keys: 'd', keywords: 'rows', action, run: () => tab.view.set('data') }];
    }
    const filter = () => {
        tab.filterOpen.set(true);
        focus.focus('editor');
    };
    const commands: Command[] = [
        { title: 'Filter rows', group, keys: 'f', keywords: 'where search', action, run: filter },
        { title: 'Filter rows', group, keys: 'mod+f', quiet: true, run: filter },
        {
            title: `Show ${structure}`,
            group,
            keys: 'd',
            keywords: 'columns schema alter sql',
            action,
            run: () => tab.view.set('structure'),
        },
        { title: 'Reload rows', group, keys: 'r', keywords: 'refresh', action, run: () => tab.reload() },
        {
            title: 'Open in another tab',
            group,
            keys: 'n',
            keywords: 'duplicate second',
            action,
            run: () => {
                database.openTable(tab.name(), { fresh: true });
                filterOf(database)?.filterOpen.set(true);
                focus.focus('editor');
            },
        },
    ];
    if (tab.filter())
        commands.push({ title: 'Clear filter', group, keywords: 'reset all', action, run: () => tab.setFilter('') });
    if (isTable) {
        commands.push(
            { title: 'Add row', group, keys: 'a', keywords: 'insert new', action, run: () => tab.insertRow() },
            {
                title: 'Copy rows to another database',
                group,
                keys: 'c',
                keywords: 'transfer move',
                action,
                run: () => database.togglePanel('copy'),
            },
        );
    }
    return [...commands, ...rowCommands(tab, clipboard)];
}

function rowCommands(tab: TableTab, clipboard: ClipboardService): Command[] {
    if (!tab.rowCount()) return [];
    const group = tab.title();
    const row = tab.row(tab.cursor.row());
    const column = tab.cursor.column();
    const name = tab.columns()[column]?.name;
    const value = row.cells[column];
    const shared = { group, quiet: true, action: true };
    const commands: Command[] = [
        {
            ...shared,
            title: `Show only ${name} = ${(value ?? 'null').slice(0, 40)}`,
            keywords: 'filter where',
            run: () => tab.setFilter(value === null ? `${name} is null` : `${name} = ${filterValue(value)}`),
        },
        { ...shared, title: 'Copy row as JSON', run: () => clipboard.copy(asJson(tab)) },
        { ...shared, title: 'Reset column widths', keywords: 'resize', run: () => tab.widths.set({}) },
    ];
    if (tab.isTable() && tab.relation()?.rowKey.length) {
        const { first, last } = tab.cursor.range();
        const title = `Delete ${last > first ? plural(last - first + 1, 'row') : 'row'}`;
        commands.push(
            { ...shared, title, keys: 'Backspace', keywords: 'remove', run: () => tab.toggleDeleted() },
            { ...shared, title, keys: 'Delete', run: () => tab.toggleDeleted() },
            {
                ...shared,
                title: 'Duplicate row',
                keys: 'shift+a',
                keywords: 'copy clone',
                run: () => tab.insertRow(row),
            },
        );
    }
    return commands;
}

function general(database: OpenDatabase, tab: Tab | undefined): Command[] {
    const group = 'Commands';
    const action = true;
    const changes = database.changes.count();
    const commands: Command[] = [];
    const add = (command: Omit<Command, 'group' | 'action'>) => commands.push({ group, action, ...command });

    if (tab?.kind === 'table' || (tab?.kind === 'query' && tab.run()?.result()?.columns.length)) {
        add({
            title: 'Export to CSV or SQL',
            keys: 'mod+e',
            keywords: 'download save dump',
            run: () => database.togglePanel('export'),
        });
    }
    if (changes) {
        add({
            title: `Review ${plural(changes, 'change')}`,
            keys: 'mod+s',
            keywords: 'save commit',
            run: () => review(database),
        });
    } else {
        // Typing is committed when a cell loses the focus, so there may be something to save after all.
        add({ title: 'Review changes', keys: 'mod+s', quiet: true, run: () => review(database) });
    }
    add({
        title: 'New query',
        keys: 'q',
        keysWhileTyping: 'mod+t',
        keywords: 'sql editor',
        run: () => {
            finishTyping();
            database.openQuery();
        },
    });
    add({ title: 'New table', keywords: 'create add', run: () => database.openNewTable() });
    for (const kind of TEMPLATE_KINDS) {
        add({ title: `New ${kind}`, quiet: true, keywords: 'create add', run: () => database.openNewObject(kind) });
    }
    add({ title: 'Undo last change', keys: 'u', quiet: true, keywords: 'revert back', run: () => undo(database) });
    add({
        title: 'Reload structure',
        keys: 'shift+r',
        quiet: true,
        keywords: 'refresh catalog',
        run: () => database.reloadCatalog(),
    });
    add({
        title: 'Reopen closed tab',
        keys: 'shift+t',
        keysWhileTyping: 'mod+shift+t',
        quiet: true,
        keywords: 'undo restore',
        run: () => {
            finishTyping();
            database.reopenClosed();
        },
    });
    if (tab) {
        add({
            title: 'Close tab',
            keys: 'x',
            keysWhileTyping: 'mod+w',
            quiet: true,
            run: () => {
                finishTyping();
                database.close(tab);
            },
        });
        add({ title: 'Close other tabs', quiet: true, run: () => database.closeOthers() });
        const object =
            tab.kind === 'table' ? tab.definition().object : tab.kind === 'definition' ? tab.object : undefined;
        if (object) {
            const { kind, name } = objectLabel(object, database.catalog());
            add({
                title: `Drop ${kind} ${name}`,
                quiet: true,
                keywords: 'remove delete',
                run: () => database.drop(object),
            });
        }
    }
    return commands;
}

/** A cell that is being edited keeps its value when the focus leaves it. */
function finishTyping() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function review(database: OpenDatabase) {
    finishTyping();
    if (database.changes.count()) database.panel.set('review');
    else database.notify('No changes to save');
}

function undo(database: OpenDatabase) {
    if (!database.changes.undo()) database.notify('Nothing to undo');
}

function filterOf(database: OpenDatabase): TableTab | undefined {
    const tab = database.active();
    return tab?.kind === 'table' ? tab : undefined;
}

function asJson(tab: TableTab): string {
    const cells = tab.row(tab.cursor.row()).cells;
    const relation = findRelation(tab.database.catalog(), tab.name());
    return JSON.stringify(Object.fromEntries(relation?.columns.map((c, i) => [c.name, cells[i]]) ?? []), null, 2);
}
