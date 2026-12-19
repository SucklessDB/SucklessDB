import { computed, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { SettingsService } from './settings.service';

/**
 * Something the user can do. Declared once: the palette lists it and its keys run it.
 */
export interface Command {
    title: string;
    group: string;
    run: (options: RunOptions) => void;
    /** `mod+k`, `shift+x`, `f`. `mod` is Cmd on macOS and Ctrl elsewhere. Only Tab goes with `ctrl`. */
    keys?: string;
    /** The same for someone writing, where letters belong to the text. */
    keysWhileTyping?: string;
    hint?: string;
    /** Other words that find it. */
    keywords?: string;
    /** Found by typing, but not listed. */
    quiet?: boolean;
    /** An action rather than a place. `>` lists only these. */
    action?: boolean;
    production?: boolean;
}

export interface RunOptions {
    newTab: boolean;
}

type Provider = () => Command[];

export const IS_MAC = navigator.platform.startsWith('Mac');

@Injectable({ providedIn: 'root' })
export class CommandService {
    private readonly settings = inject(SettingsService);
    private readonly providers = signal<Provider[]>([]);

    public readonly paletteOpen = signal(false);
    public readonly commands = computed(() => this.providers().flatMap(provide => provide()));

    constructor() {
        document.addEventListener('keydown', event => this.onKeydown(event));
    }

    /** Adds commands for as long as the calling component lives. Later ones win a shortcut. */
    public provide(provider: Provider) {
        const destroyRef = inject(DestroyRef);
        this.providers.update(all => [...all, provider]);
        destroyRef.onDestroy(() => this.providers.update(all => all.filter(p => p !== provider)));
    }

    private onKeydown(event: KeyboardEvent) {
        if (event.defaultPrevented || event.isComposing) return;
        const keys = keysOf(event);
        if (keys === 'mod+k') {
            event.preventDefault();
            this.paletteOpen.update(open => !open);
            return;
        }
        if (this.paletteOpen() || (isTyping(event.target) && isForText(keys))) return;
        const command = this.commands().findLast(c => c.keys === keys || c.keysWhileTyping === keys);
        if (!command) return;
        event.preventDefault();
        command.run({ newTab: false });
    }

    /** Arrow keys, and HJKL when they are turned on. */
    public direction(event: KeyboardEvent): { rows: number; columns: number } | undefined {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const vim: Record<string, string> = { h: 'ArrowLeft', j: 'ArrowDown', k: 'ArrowUp', l: 'ArrowRight' };
        const key = (this.settings.value().vimKeys && vim[event.key]) || event.key;
        return MOVES[key];
    }
}

const FAR = 1e6;
const MOVES: Record<string, { rows: number; columns: number }> = {
    ArrowUp: { rows: -1, columns: 0 },
    ArrowDown: { rows: 1, columns: 0 },
    ArrowLeft: { rows: 0, columns: -1 },
    ArrowRight: { rows: 0, columns: 1 },
    PageUp: { rows: -15, columns: 0 },
    PageDown: { rows: 15, columns: 0 },
    Home: { rows: 0, columns: -FAR },
    End: { rows: 0, columns: FAR },
};

export function keysOf(event: KeyboardEvent): string {
    const digit = event.code.match(/^Digit(\d)$/)?.[1];
    const key = digit ?? (event.key.length === 1 ? event.key.toLowerCase() : event.key);
    // `?` already needs Shift on most layouts, letters and digits do not.
    const shift = event.shiftKey && (event.key.length > 1 || /^[a-z0-9]$/.test(key));
    // Cmd+Tab belongs to macOS, so with Tab it is always Ctrl.
    const mod = key === 'Tab' ? 'ctrl+' : 'mod+';
    return [event.metaKey || event.ctrlKey ? mod : '', event.altKey ? 'alt+' : '', shift ? 'shift+' : '', key].join('');
}

const SYMBOLS: Record<string, string> = {
    Backspace: '⌫',
    Escape: 'Esc',
    ' ': 'Space',
    ArrowLeft: '←',
    ArrowRight: '→',
    ctrl: IS_MAC ? '⌃' : 'Ctrl ',
    shift: '⇧',
    alt: IS_MAC ? '⌥' : 'Alt ',
    mod: IS_MAC ? '⌘' : 'Ctrl ',
};

/** `mod+shift+k` as it is printed on keys. */
export function showKeys(keys: string): string {
    return keys
        .split('+')
        .map(part => SYMBOLS[part] ?? (part.length === 1 ? part.toUpperCase() : part))
        .join('');
}

/** In a text, Cmd with an arrow goes to the end of the line. */
function isForText(keys: string): boolean {
    return !/^(mod|ctrl)\+/.test(keys) || keys.includes('Arrow');
}

export function isTyping(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    );
}
