import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { SavedConnection } from '@tauri-bindings';
import { isKind, messageOf } from './backend';
import { WorkspaceService } from './workspace.service';

export type Attempt =
    | { id: string; state: 'connecting' }
    | { id: string; state: 'failed'; message: string }
    | { id: string; state: 'unknownHost'; host: string; port: number; fingerprint: string };

/** Connects, and keeps what happened for the connection list to show. */
@Injectable({ providedIn: 'root' })
export class ConnectorService {
    private readonly router = inject(Router);
    private readonly workspace = inject(WorkspaceService);
    private readonly last = signal<Attempt | undefined>(undefined);
    public readonly attempt = this.last.asReadonly();

    public async connect(connection: SavedConnection, trustedHost: string | null = null) {
        if (this.last()?.state === 'connecting') return;
        const { id } = connection;
        this.last.set({ id, state: 'connecting' });
        try {
            await this.workspace.connect(connection, trustedHost);
            this.last.set(undefined);
        } catch (error) {
            this.last.set(explain(id, error));
            // Also reached from the palette inside another database, where there is nowhere to show it.
            await this.router.navigate(['/connections']);
        }
    }

    public dismiss() {
        this.last.set(undefined);
    }
}

function explain(id: string, error: unknown): Attempt {
    if (!isKind(error, 'unknownHost')) return { id, state: 'failed', message: messageOf(error) };
    const { host, port, fingerprint } = error.detail;
    return { id, state: 'unknownHost', host, port, fingerprint };
}
