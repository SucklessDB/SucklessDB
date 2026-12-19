import { effect, Injectable, inject, signal } from '@angular/core';
import { type ConnectionConfig, commands, type SavedConnection, type SecretsInput } from '@tauri-bindings';
import { plural } from '@/models/names';
import { call } from './backend';
import { WorkspaceService } from './workspace.service';

/** Like people sort names: case does not matter and "Shop 2" comes before "Shop 10". */
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

@Injectable({ providedIn: 'root' })
export class ConnectionsService {
    private readonly workspace = inject(WorkspaceService);
    private readonly all = signal<readonly SavedConnection[]>([]);
    /** Sorted by name. */
    public readonly connections = this.all.asReadonly();
    /** The highlighted row. Remembered while the user is in a database. */
    public readonly selectedId = signal<string | undefined>(undefined);

    constructor() {
        // Coming back from a database, however it was opened, finds its connection selected.
        effect(() => {
            const session = this.workspace.session();
            if (session) this.selectedId.set(session.connection.id);
        });
    }

    public async load() {
        const saved = await call(commands.listConnections());
        this.all.set(saved.toSorted((a, b) => names.compare(a.config.name, b.config.name)));
    }

    /** A changed connection has to connect again, so an open one is closed. */
    public async save(id: string | null, config: ConnectionConfig, secrets: SecretsInput): Promise<SavedConnection> {
        const unsaved = id ? this.workspace.unsavedCount(id) : 0;
        if (unsaved) throw new Error(`Save or discard ${plural(unsaved, 'unsaved change')} in its tables first`);
        const savedId = await call(commands.saveConnection(id, config, secrets));
        if (id) await this.workspace.disconnect(id);
        await this.load();
        this.selectedId.set(savedId);
        return { id: savedId, config };
    }

    public async delete(id: string) {
        await this.workspace.disconnect(id);
        try {
            await call(commands.deleteConnection(id));
        } finally {
            // The connection can be gone even when its password could not be deleted.
            await this.load();
            if (!this.all().some(c => c.id === id)) this.workspace.forget(id);
        }
    }
}
