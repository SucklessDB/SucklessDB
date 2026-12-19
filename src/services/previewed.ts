import { computed, effect, type Signal, signal, untracked } from '@angular/core';
import { messageOf } from './backend';

export interface Preview<T> {
    /** The last SQL that was read. It stays while the next one is on its way. */
    statements: Signal<readonly string[] | undefined>;
    error: Signal<string | undefined>;
    /** What `statements` would do. Undefined while they belong to an older change, so nothing unseen can run. */
    ready: Signal<T | undefined>;
}

/** Reads the SQL of a change, again whenever it changes. */
export function previewed<T>(change: () => T | undefined, read: (change: T) => Promise<readonly string[]>): Preview<T> {
    const answer = signal<{ change: T | undefined; statements: readonly string[]; error?: string } | undefined>(
        undefined,
    );
    effect(() => {
        const asked = change();
        if (asked === undefined) return answer.set({ change: asked, statements: [] });
        const keep = (statements: readonly string[], error?: string) => {
            if (asked === untracked(change)) answer.set({ change: asked, statements, error });
        };
        read(asked).then(
            statements => keep(statements),
            error => keep([], messageOf(error)),
        );
    });
    const current = computed(() => (answer()?.change === change() ? answer() : undefined));
    return {
        statements: computed(() => answer()?.statements),
        error: computed(() => current()?.error),
        ready: computed(() => (current()?.statements.length ? current()?.change : undefined)),
    };
}
