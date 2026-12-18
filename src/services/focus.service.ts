import { afterNextRender, computed, DestroyRef, Injectable, Injector, inject, signal } from '@angular/core';

/** A part of the window the keyboard can be in. */
export type Region = 'sidebar' | 'editor' | 'main';

export interface Hint {
    keys: string;
    label: string;
}

interface Registration {
    region: Region;
    focus: () => void;
    /** Keys worth knowing while it has the focus. */
    hints: () => Hint[];
}

/** Moves the focus between parts of the window that do not know about each other. */
@Injectable({ providedIn: 'root' })
export class FocusService {
    private readonly injector = inject(Injector);
    private readonly registrations: Registration[] = [];
    private readonly current = signal<Registration | undefined>(undefined);

    public readonly region = computed(() => this.current()?.region);
    public readonly hints = computed(() => this.current()?.hints() ?? []);

    /** Call the result when the region gets the focus. */
    public register(region: Region, focus: () => void, hints: () => Hint[] = () => []): () => void {
        const registration = { region, focus, hints };
        this.registrations.push(registration);
        inject(DestroyRef).onDestroy(() => {
            this.registrations.splice(this.registrations.indexOf(registration), 1);
            this.current.update(current => (current === registration ? undefined : current));
        });
        return () => this.current.set(registration);
    }

    /** Waits for the next render, so it also reaches what a click is just about to show. */
    public focus(region: Region) {
        afterNextRender(() => this.registrations.findLast(r => r.region === region)?.focus(), {
            injector: this.injector,
        });
    }
}
