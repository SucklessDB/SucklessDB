import { computed, signal } from '@angular/core';
import {
    type Catalog,
    commands,
    type DatabaseRef,
    type DatabaseType,
    type ObjectName,
    type ObjectRef,
    type SavedConnection,
    type SchemaChange,
} from '@tauri-bindings';
import { call, messageOf } from '@/services/backend';
import type { SettingsService } from '@/services/settings.service';
import { displayName, objectExists, sameName } from './names';
import { DefinitionTab, NewTableTab } from './object-tabs';
import { PendingChanges } from './pending-changes';
import { QueryTab } from './query-tab';
import type { SavedTab, SavedTabs } from './saved-workspace';
import { TableTab, type TableView } from './table-tab';
import { type TemplateKind, template } from './templates';

export type Tab = TableTab | QueryTab | DefinitionTab | NewTableTab;
export type Panel = 'export' | 'copy' | 'review' | 'drop';

const CLOSED_LIMIT = 20;

/** One database the user opened: its catalog, tabs and unsaved edits. */
export class OpenDatabase {
    public readonly ref: DatabaseRef;
    public readonly catalog = signal<Catalog | undefined>(undefined);
    public readonly loadError = signal<string | undefined>(undefined);
    public readonly changes = new PendingChanges();
    public readonly tabs = signal<readonly Tab[]>([]);
    public readonly activeId = signal<string | undefined>(undefined);
    public readonly panel = signal<Panel | undefined>(undefined);
    /** What the `drop` panel asks about. */
    public readonly dropping = signal<ObjectRef | undefined>(undefined);
    public readonly active = computed(() => this.tabs().find(t => t.id === this.activeId()));
    public readonly pageSize = computed(() => this.settings.value().pageSize);

    private closed: { tab: Tab; index: number }[] = [];
    private nextQuery = 1;

    constructor(
        public readonly connection: SavedConnection,
        public readonly name: string,
        public readonly settings: SettingsService,
        public readonly notify: (message: string) => void,
    ) {
        this.ref = { connection: connection.id, database: name };
    }

    /** What has to be typed before writing here, when it has to be. */
    public readonly confirmName = computed(() => {
        const guarded = this.connection.config.isProduction && this.settings.value().confirmProduction;
        return guarded ? this.name : undefined;
    });

    public get dialect(): DatabaseType {
        return this.connection.config.dbType;
    }

    public async reloadCatalog() {
        try {
            this.catalog.set(await call(commands.loadCatalog(this.ref)));
            this.loadError.set(undefined);
            this.dropStaleTabs();
        } catch (error) {
            this.loadError.set(messageOf(error));
        }
        this.readActive();
    }

    public async applySchemaChange(change: SchemaChange) {
        this.refuseLosingEdits(change);
        const catalog = await call(commands.applySchemaChange(this.ref, change));
        if (change.kind === 'renameTable') {
            for (const tab of this.tableTabs(change.table)) tab.name.set({ ...change.table, name: change.to });
        }
        this.catalog.set(catalog);
        this.dropStaleTabs();
        if ('table' in change) for (const tab of this.tableTabs(change.table)) tab.reload();
    }

    /** Edits are kept by the name of their table, so without it they could be neither saved nor found. */
    private refuseLosingEdits(change: SchemaChange) {
        const dropped = change.kind === 'dropObject' && change.object.kind === 'table' ? change.object.name : undefined;
        const name = change.kind === 'renameTable' ? change.table : dropped;
        if (name && this.changes.touches(name)) {
            throw new Error(`Save or discard the unsaved changes in ${displayName(name, this.catalog())} first`);
        }
    }

    /** Reuses a tab of the same table unless `fresh`. A tab with another filter is left alone. */
    public openTable(
        name: ObjectName,
        options: { filter?: string; view?: TableView; fresh?: boolean; from?: Tab } = {},
    ): TableTab {
        const { filter, view = 'data', fresh = false, from } = options;
        const open = fresh ? [] : this.tableTabs(name);
        const active = this.active();
        const same =
            filter === undefined
                ? (open.find(t => t === active) ?? open.find(t => !t.filter()) ?? open[0])
                : (open.find(t => t.filter() === filter) ?? open.find(t => !t.filter() && t !== from));
        const tab = same ?? this.add(new TableTab(this, name));
        tab.view.set(view);
        if (from && tab !== from) tab.openedFrom = from.id;
        const filterChanged = filter !== undefined && tab.filter() !== filter;
        if (filterChanged) tab.setFilter(filter);
        else if (!same) tab.reload();
        this.activate(tab);
        return tab;
    }

    public openQuery(sql = ''): QueryTab {
        const tab = this.add(new QueryTab(this, `Query ${this.nextQuery++}`, sql));
        this.activate(tab);
        return tab;
    }

    public openDefinition(object: ObjectRef, title: string): DefinitionTab {
        const key = JSON.stringify(object);
        const same = this.tabs().find(
            (t): t is DefinitionTab => t.kind === 'definition' && JSON.stringify(t.object) === key,
        );
        const tab = same ?? this.add(new DefinitionTab(this, title, object));
        this.activate(tab);
        return tab;
    }

    public openNewObject(kind: TemplateKind) {
        this.activate(this.add(new DefinitionTab(this, `New ${kind}`, undefined, template(kind, this.dialect))));
    }

    public drop(object: ObjectRef) {
        this.dropping.set(object);
        this.panel.set('drop');
    }

    public openNewTable() {
        this.activate(this.tabs().find(t => t.kind === 'newTable') ?? this.add(new NewTableTab(this)));
    }

    public activate(tab: Tab) {
        if (this.activeId() !== tab.id && this.panel() !== 'review') this.panel.set(undefined);
        this.activeId.set(tab.id);
        this.readActive();
    }

    /** The tab next to the active one. After the last comes the first. */
    public activateNext(step: 1 | -1) {
        const tabs = this.tabs();
        const at = tabs.findIndex(t => t.id === this.activeId());
        const next = tabs[(at + step + tabs.length) % tabs.length];
        if (next) this.activate(next);
    }

    public close(tab: Tab) {
        const index = this.tabs().indexOf(tab);
        if (index < 0) return;
        this.closed = [...this.closed, { tab, index }].slice(-CLOSED_LIMIT);
        this.tabs.update(tabs => tabs.filter(t => t !== tab));
        if (this.activeId() !== tab.id) return;
        const origin = tab.kind === 'table' ? this.tabs().find(t => t.id === tab.openedFrom) : undefined;
        this.activeId.set((origin ?? this.tabs()[Math.min(index, this.tabs().length - 1)])?.id);
        this.readActive();
        this.panel.set(undefined);
    }

    public closeOthers() {
        const active = this.active();
        for (const tab of this.tabs()) if (tab !== active) this.close(tab);
    }

    public reopenClosed() {
        const last = this.closed.pop();
        if (!last) return this.notify('No closed tab');
        this.tabs.update(tabs => tabs.toSpliced(last.index, 0, last.tab));
        this.activate(last.tab);
    }

    public togglePanel(panel: Panel) {
        this.panel.update(open => (open === panel ? undefined : panel));
    }

    /** Reads open tables again, after something changed their rows. */
    public reloadTables(names?: readonly ObjectName[]) {
        for (const tab of this.tabs()) {
            if (tab.kind === 'table' && (!names || names.some(n => sameName(n, tab.name())))) tab.reload();
        }
    }

    /** The tabs as they are now, to open them again after a restart. */
    public snapshot(): SavedTabs {
        const kept = this.tabs().flatMap(tab => {
            const saved = saveTab(tab);
            return saved ? [{ id: tab.id, saved }] : [];
        });
        return { tabs: kept.map(k => k.saved), active: kept.findIndex(k => k.id === this.activeId()) };
    }

    /** Runs nothing: rows are read once a table is on screen, queries wait for the user. */
    public restore({ tabs: saved, active }: SavedTabs) {
        const tabs = saved.map(tab => this.restoreTab(tab));
        this.tabs.set(tabs);
        this.activeId.set((tabs[active] ?? tabs.at(-1))?.id);
        const numbers = tabs.map(tab => Number(/^Query (\d+)$/.exec(tab.title())?.[1] ?? 0));
        this.nextQuery = Math.max(0, ...numbers) + 1;
    }

    private restoreTab(saved: SavedTab): Tab {
        if (saved.kind === 'query') return new QueryTab(this, saved.title, saved.sql);
        if (saved.kind === 'definition') return new DefinitionTab(this, saved.title, saved.object, saved.draft);
        const tab = new TableTab(this, saved.name);
        tab.view.set(saved.view);
        tab.filter.set(saved.filter);
        tab.sort.set(saved.sort);
        tab.loading.set(true);
        return tab;
    }

    private readActive() {
        const tab = this.active();
        // Before the catalog arrives the table can still turn out to be gone.
        if (tab?.kind === 'table' && !tab.wasRead && (this.catalog() || this.loadError())) tab.reload();
    }

    private tableTabs(name: ObjectName): TableTab[] {
        return this.tabs().filter((t): t is TableTab => t.kind === 'table' && sameName(t.name(), name));
    }

    private add<T extends Tab>(tab: T): T {
        const after = this.tabs().findIndex(t => t.id === this.activeId());
        this.tabs.update(tabs => tabs.toSpliced(after + 1, 0, tab));
        return tab;
    }

    private dropStaleTabs() {
        for (const tab of this.tabs()) if (this.isStale(tab)) this.close(tab);
        this.closed = this.closed.filter(({ tab }) => !this.isStale(tab));
    }

    private isStale(tab: Tab): boolean {
        if (tab.kind === 'table') return !tab.relation();
        return tab.kind === 'definition' && !!tab.object && !objectExists(this.catalog(), tab.object);
    }
}

/** The form of a new table is too short-lived to be kept. */
function saveTab(tab: Tab): SavedTab | undefined {
    if (tab.kind === 'newTable') return;
    if (tab.kind === 'query') return { kind: 'query', title: tab.title(), sql: tab.sql() };
    if (tab.kind === 'definition') {
        return { kind: 'definition', title: tab.title(), object: tab.object, draft: tab.draft() };
    }
    return { kind: 'table', name: tab.name(), view: tab.view(), filter: tab.filter(), sort: tab.sort() };
}
