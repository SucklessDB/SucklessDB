import { signal } from '@angular/core';
import { commands, type ObjectRef } from '@tauri-bindings';
import { call, messageOf } from '@/services/backend';
import type { OpenDatabase } from './open-database';
import type { EditorMemory } from './query-tab';

/** The source of a view, function, procedure or trigger. Without an object it is a new one. */
export class DefinitionTab {
    public readonly kind = 'definition';
    public readonly id = crypto.randomUUID();
    public readonly title;
    public readonly sql = signal<string | undefined>(undefined);
    /** Set while it is being edited. */
    public readonly draft;
    public readonly saving = signal(false);
    public readonly error = signal<string | undefined>(undefined);
    public readonly editorMemory: EditorMemory = {};

    constructor(
        public readonly database: OpenDatabase,
        title: string,
        public readonly object?: ObjectRef,
        draft?: string,
    ) {
        this.title = signal(title);
        this.draft = signal(draft);
        if (object) this.load(object);
    }

    public edit() {
        this.error.set(undefined);
        this.draft.set(this.sql());
    }

    public cancel() {
        this.error.set(undefined);
        this.draft.set(undefined);
        if (!this.object) this.database.close(this);
    }

    /** Returns whether it worked. */
    public async save(): Promise<boolean> {
        const sql = this.draft();
        if (sql === undefined || this.saving()) return false;
        this.saving.set(true);
        this.error.set(undefined);
        try {
            await this.database.applySchemaChange({ kind: 'saveObject', replaces: this.object ?? null, sql });
            this.draft.set(undefined);
            if (this.object) await this.load(this.object);
            else this.database.close(this);
            return true;
        } catch (error) {
            this.error.set(messageOf(error));
            return false;
        } finally {
            this.saving.set(false);
        }
    }

    private async load(object: ObjectRef) {
        try {
            this.sql.set(await call(commands.objectDefinition(this.database.ref, object)));
        } catch (error) {
            this.error.set(messageOf(error));
        }
    }
}

/** The form for a new table. */
export class NewTableTab {
    public readonly kind = 'newTable';
    public readonly id = crypto.randomUUID();
    public readonly title = signal('New table');

    constructor(public readonly database: OpenDatabase) {}
}
