import { computed, effect, Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { commands, type SavedConnection, type ServerInfo } from '@tauri-bindings';
import { OpenDatabase } from '@/models/open-database';
import { readWorkspace, type SavedWorkspace, writeWorkspace } from '@/models/saved-workspace';
import { ToastService } from '@/ui-utils/toast/toast.service';
import { call } from './backend';
import { SettingsService } from './settings.service';

const WRITE_DELAY = 500;

/** A server the user is connected to. */
export interface Session {
    connection: SavedConnection;
    info: ServerInfo;
    /** Databases opened so far, by name. */
    open: Record<string, OpenDatabase>;
    lastDatabase?: string;
}

/** Connected servers and the database on screen. Outlives the pages, so leaving one loses nothing. */
@Injectable({ providedIn: 'root' })
export class WorkspaceService {
    private readonly router = inject(Router);
    private readonly settings = inject(SettingsService);
    private readonly toasts = inject(ToastService);

    private readonly allSessions = signal<Record<string, Session>>({});
    private readonly activeConnection = signal<string | undefined>(undefined);
    private readonly lastVisit = signal<{ connection: string } | undefined>(undefined);
    /** As it was after the last start, with what was closed since then. */
    private readonly kept = signal<SavedWorkspace>(readWorkspace());
    /** Tabs of every connection, also of those that are closed now. */
    private readonly saved = computed(() => this.withOpenTabs(this.kept()));
    private writing?: ReturnType<typeof setTimeout>;

    public readonly sessions = this.allSessions.asReadonly();
    /** The connection that was on screen last. Every visit is a new object, so coming again is noticed too. */
    public readonly visit = this.lastVisit.asReadonly();
    public readonly session = computed(() => this.allSessions()[this.activeConnection() ?? '']);
    /** Undefined on a server where no database is open yet. */
    public readonly database = computed(() => this.session()?.open[this.session()?.lastDatabase ?? '']);
    /** Where the user was before the app was closed, until they go somewhere else. */
    public readonly last = computed(() => this.saved().last);
    /** Databases by when they were last used, newest first. */
    public readonly recent = signal<readonly OpenDatabase[]>([]);

    constructor() {
        // Every typed letter changes it, so it is written only once in a while.
        effect(() => {
            this.saved();
            this.writing ??= setTimeout(() => this.write(), WRITE_DELAY);
        });
        addEventListener('pagehide', () => this.write());
    }

    /** Right now, for when the window is about to go away. */
    public write() {
        clearTimeout(this.writing);
        this.writing = undefined;
        try {
            writeWorkspace(this.saved());
        } catch {
            this.toasts.toast('alert-error', 'Tabs are too large to be kept for the next start');
        }
    }

    /** A server with one database opens it; with more, the user picks. Coming back returns where they left. */
    public async connect(connection: SavedConnection) {
        await this.ensureSession(connection);
        this.enter(connection.id);
        const { info, lastDatabase } = this.allSessions()[connection.id];
        const only = info.databases.length === 1 ? info.databases[0] : undefined;
        const target = lastDatabase ?? only;
        await this.router.navigate(['/database']);
        if (target) await this.openDatabase(target);
    }

    /** Connects without going there. */
    public async ensureSession(connection: SavedConnection, trustedHost: string | null = null) {
        if (this.allSessions()[connection.id]) return;
        const info = await call(commands.connect(connection.id, trustedHost));
        const lastDatabase = this.saved().connections[connection.id]?.lastDatabase;
        const exists = lastDatabase !== undefined && info.databases.includes(lastDatabase);
        this.setSession({ connection, info, open: {}, lastDatabase: exists ? lastDatabase : undefined });
    }

    public async openDatabase(name: string, connectionId = this.activeConnection()) {
        const session = this.allSessions()[connectionId ?? ''];
        if (!session) return;
        const known = session.open[name];
        const database =
            known ??
            new OpenDatabase(session.connection, name, this.settings, message =>
                this.toasts.toast('alert-info', message),
            );
        const tabs = this.saved().connections[session.connection.id]?.databases[name];
        if (!known && tabs) database.restore(tabs);
        this.enter(session.connection.id);
        this.setSession({ ...session, lastDatabase: name, open: { ...session.open, [name]: database } });
        this.recent.update(all => [database, ...all.filter(d => d !== database)]);
        if (!known) await database.reloadCatalog();
    }

    public async refreshDatabases() {
        const session = this.session();
        if (!session) return;
        this.setSession({ ...session, info: await call(commands.connect(session.connection.id, null)) });
    }

    public home() {
        const { last } = this.saved();
        this.kept.update(kept => ({ ...kept, last: last && { ...last, onScreen: false } }));
        this.activeConnection.set(undefined);
        return this.router.navigate(['/connections']);
    }

    /** Tabs come back with the next connection. Unsaved edits are lost, so the caller asks first. */
    public async disconnect(id = this.activeConnection()) {
        if (!id) return;
        this.kept.set(this.saved());
        if (id === this.activeConnection()) await this.home();
        this.allSessions.update(({ [id]: _, ...rest }) => rest);
        this.recent.update(all => all.filter(d => d.connection.id !== id));
        await call(commands.disconnect(id));
    }

    public unsavedCount(connectionId: string): number {
        const open = Object.values(this.allSessions()[connectionId]?.open ?? {});
        return open.reduce((sum, database) => sum + database.changes.count(), 0);
    }

    /** Tabs that come back once it connects. */
    public savedTabCount(connectionId: string): number {
        const databases = Object.values(this.saved().connections[connectionId]?.databases ?? {});
        return databases.reduce((sum, { tabs }) => sum + tabs.length, 0);
    }

    public forget(connectionId: string) {
        this.kept.update(({ connections: { [connectionId]: _, ...connections }, last }) => ({
            connections,
            last: last?.connection === connectionId ? undefined : last,
        }));
    }

    private withOpenTabs({ connections, last }: SavedWorkspace): SavedWorkspace {
        const active = this.activeConnection();
        const current = Object.values(this.allSessions()).map(({ connection, lastDatabase, open }) => ({
            id: connection.id,
            lastDatabase,
            databases: Object.fromEntries(Object.values(open).map(d => [d.name, d.snapshot()])),
        }));
        const all = { ...connections };
        for (const { id, lastDatabase, databases } of current) {
            all[id] = { lastDatabase, databases: { ...all[id]?.databases, ...databases } };
        }
        return { connections: all, last: active ? { connection: active, onScreen: true } : last };
    }

    private enter(connection: string) {
        this.activeConnection.set(connection);
        this.lastVisit.set({ connection });
    }

    private setSession(session: Session) {
        this.allSessions.update(all => ({ ...all, [session.connection.id]: session }));
    }
}
