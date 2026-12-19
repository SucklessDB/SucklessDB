import type { SavedConnection } from '@tauri-bindings';
import type { SettingsService } from '@/services/settings.service';
import { OpenDatabase } from './open-database';
import { readWorkspace, type SavedTabs, writeWorkspace } from './saved-workspace';

function storage(entries: Record<string, string>): Storage {
    const items = new Map(Object.entries(entries));
    return {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
        removeItem: (key: string) => items.delete(key),
    } as unknown as Storage;
}

describe('saved workspace', () => {
    it('takes over queries kept by older versions', () => {
        const old = storage({ 'sucklessdb.drafts': '{"id-1/my/shop":["select 1","select 2"]}' });
        const workspace = readWorkspace(old);
        expect(workspace.connections['id-1'].databases['my/shop']).toEqual({
            tabs: [
                { kind: 'query', title: 'Query 1', sql: 'select 1' },
                { kind: 'query', title: 'Query 2', sql: 'select 2' },
            ],
            active: 1,
        });
        writeWorkspace(workspace, old);
        expect(old.getItem('sucklessdb.drafts')).toBeNull();
        expect(readWorkspace(old)).toEqual(workspace);
    });

    it('starts empty when there is nothing readable', () => {
        expect(readWorkspace(storage({}))).toEqual({ connections: {} });
        expect(readWorkspace(storage({ 'sucklessdb.workspace': '{oops' }))).toEqual({ connections: {} });
    });
});

describe('tabs of a database', () => {
    const open = () => new OpenDatabase({ id: 'a' } as SavedConnection, 'shop', {} as SettingsService, () => {});
    const saved: SavedTabs = {
        tabs: [
            { kind: 'query', title: 'Query 4', sql: 'select 1' },
            {
                kind: 'table',
                name: { schema: 'public', name: 'orders' },
                view: 'structure',
                filter: 'id < 3',
                sort: { column: 'id', descending: true },
            },
        ],
        active: 0,
    };

    it('come back the way they were left', () => {
        const database = open();
        database.restore(saved);
        expect(database.snapshot()).toEqual(saved);
        expect(database.active()?.title()).toBe('Query 4');
    });

    it('do not give a new query a name that is taken', () => {
        const database = open();
        database.restore(saved);
        expect(database.openQuery().title()).toBe('Query 5');
    });
});
