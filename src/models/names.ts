import type { Catalog, ObjectName, ObjectRef, Relation } from '@tauri-bindings';

/** Objects outside the default schema are shown with it. */
export function displayName(name: ObjectName, catalog: Catalog | undefined): string {
    return !catalog || name.schema === catalog.defaultSchema ? name.name : `${name.schema}.${name.name}`;
}

export function sameName(a: ObjectName, b: ObjectName): boolean {
    return a.schema === b.schema && a.name === b.name;
}

export function findRelation(catalog: Catalog | undefined, name: ObjectName): Relation | undefined {
    return catalog?.relations.find(r => sameName(r.name, name));
}

export function plural(count: number, one: string, many = `${one}s`): string {
    return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

export function objectExists(catalog: Catalog | undefined, object: ObjectRef): boolean {
    if (!catalog) return false;
    if (object.kind === 'trigger') {
        return catalog.triggers.some(t => t.name === object.name && sameName(t.table, object.table));
    }
    if (object.kind === 'routine') {
        return catalog.routines.some(r => sameName(r.name, object.name) && r.arguments === object.arguments);
    }
    return !!findRelation(catalog, object.name);
}

export function objectLabel(object: ObjectRef, catalog: Catalog | undefined): { kind: string; name: string } {
    if (object.kind === 'trigger') return { kind: 'trigger', name: object.name };
    const kind = object.kind === 'routine' ? object.routine : object.kind;
    return { kind, name: displayName(object.name, catalog) };
}
