import { computed, effect, Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { commands, type SavedConnection, type ServerInfo } from '@tauri-bindings';
import { OpenDatabase } from '@/models/open-database';
import { ToastService } from '@/ui-utils/toast/toast.service';
import { call } from './backend';
import { SettingsService } from './settings.service';

/** A server the user is connected to. */
export interface Session {
    connection: SavedConnection;
    info: ServerInfo;
    /** Databases opened so far, by name. */
    open: Record<string, OpenDatabase>;
    lastDatabase?: string;
}

const DRAFTS_KEY = 'sucklessdb.drafts';

/** Connected servers and the database on screen. Outlives the pages, so leaving one loses nothing. */
@Injectable({ providedIn: 'root' })
export class WorkspaceService {
    private readonly router = inject(Router);
    private readonly settings = inject(SettingsService);
    private readonly toasts = inject(ToastService);

    private readonly allSessions = signal<Record<string, Session>>({});
    private readonly activeConnection = signal<string | undefined>(undefined);
    private readonly drafts = readDrafts();

    public readonly sessions = this.allSessions.asReadonly();
    public readonly session = computed(() => this.allSessions()[this.activeConnection() ?? '']);
    /** Undefined on a server where no database is open yet. */
    public readonly database = computed(() => this.session()?.open[this.session()?.lastDatabase ?? '']);
    /** Databases by when they were last used, newest first. */
    public readonly recent = signal<readonly OpenDatabase[]>([]);

    constructor() {
        effect(() => {
            for (const session of Object.values(this.allSessions())) {
                for (const database of Object.values(session.open)) this.drafts[key(database)] = database.drafts();
            }
            localStorage.setItem(DRAFTS_KEY, JSON.stringify(this.drafts));
        });
    }

    /** A server with one database opens it; with more, the user picks. Coming back returns where they left. */
    public async connect(connection: SavedConnection, trustedHost: string | null = null) {
        await this.ensureSession(connection, trustedHost);
        this.activeConnection.set(connection.id);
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
        this.setSession({ connection, info, open: {} });
    }

    public async openDatabase(name: string, connectionId = this.activeConnection()) {
        const session = this.allSessions()[connectionId ?? ''];
        if (!session) return;
        const known = session.open[name];
        const drafts = this.drafts[`${session.connection.id}/${name}`] ?? [];
        const database =
            known ??
            new OpenDatabase(session.connection, name, this.settings, message =>
                this.toasts.toast('alert-info', message),
            );
        this.activeConnection.set(session.connection.id);
        this.setSession({ ...session, lastDatabase: name, open: { ...session.open, [name]: database } });
        this.recent.update(all => [database, ...all.filter(d => d !== database)]);
        if (known) return;
        for (const sql of drafts) database.openQuery(sql);
        await database.reloadCatalog();
    }

    public async refreshDatabases() {
        const session = this.session();
        if (!session) return;
        this.setSession({ ...session, info: await call(commands.connect(session.connection.id, null)) });
    }

    public home() {
        this.activeConnection.set(undefined);
        return this.router.navigate(['/connections']);
    }

    /** Unsaved edits are lost with the connection, so the caller asks first. */
    public async disconnect(id = this.activeConnection()) {
        if (!id) return;
        if (id === this.activeConnection()) await this.home();
        this.allSessions.update(({ [id]: _, ...rest }) => rest);
        this.recent.update(all => all.filter(d => d.connection.id !== id));
        await call(commands.disconnect(id));
    }

    public unsavedCount(connectionId: string): number {
        const open = Object.values(this.allSessions()[connectionId]?.open ?? {});
        return open.reduce((sum, database) => sum + database.changes.count(), 0);
    }

    private setSession(session: Session) {
        this.allSessions.update(all => ({ ...all, [session.connection.id]: session }));
    }
}

function key(database: OpenDatabase): string {
    return `${database.connection.id}/${database.name}`;
}

function readDrafts(): Record<string, string[]> {
    try {
        return JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{}');
    } catch {
        return {};
    }
}
