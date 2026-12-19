/** Where a shortcut works. In the sidebar its own keys come before those of the open tab. */
type Place = 'everywhere' | 'connections' | 'database' | 'sidebar' | 'rows' | 'structure' | 'query' | 'definition';

interface Shortcut {
    /** `mod+t`, `shift+x`, `f`. `mod` is Cmd on macOS and Ctrl elsewhere. Only Tab goes with `ctrl`. */
    keys: readonly string[];
    places: readonly Place[];
}

/** Every shortcut that can be changed in the settings. While writing only those with Cmd or Ctrl work. */
export const SHORTCUTS = {
    disconnect: { keys: ['shift+x'], places: ['everywhere'] },
    new: { keys: ['n'], places: ['connections', 'sidebar', 'structure'] },
    edit: { keys: ['e'], places: ['connections', 'sidebar', 'structure', 'query', 'definition'] },
    delete: { keys: ['Backspace', 'Delete'], places: ['connections', 'sidebar', 'rows', 'structure'] },
    copy: { keys: ['y'], places: ['rows', 'structure', 'query', 'definition'] },

    goToConnections: { keys: ['shift+0'], places: ['database'] },
    goToSidebar: { keys: ['s', 'mod+0'], places: ['database'] },
    newQuery: { keys: ['q', 'mod+t'], places: ['database'] },
    closeTab: { keys: ['x', 'mod+w'], places: ['database'] },
    reopenTab: { keys: ['shift+t', 'mod+shift+t'], places: ['database'] },
    previousTab: { keys: ['mod+ArrowLeft', 'ctrl+shift+Tab'], places: ['database'] },
    nextTab: { keys: ['mod+ArrowRight', 'ctrl+Tab'], places: ['database'] },
    save: { keys: ['mod+s'], places: ['database'] },
    undo: { keys: ['u'], places: ['database'] },
    export: { keys: ['mod+e'], places: ['database'] },
    reloadStructure: { keys: ['shift+r'], places: ['database'] },

    filter: { keys: ['f', 'mod+f'], places: ['rows'] },
    reloadRows: { keys: ['r'], places: ['rows'] },
    rowDetail: { keys: [' '], places: ['rows', 'query'] },
    openLink: { keys: ['o'], places: ['rows'] },
    sortColumn: { keys: ['t'], places: ['rows'] },
    addRow: { keys: ['a'], places: ['rows'] },
    duplicateRow: { keys: ['shift+a'], places: ['rows'] },
    setNull: { keys: ['mod+Backspace'], places: ['rows'] },
    copyToDatabase: { keys: ['c'], places: ['rows'] },
    openInNewTab: { keys: ['n'], places: ['rows'] },
    toggleStructure: { keys: ['d'], places: ['rows', 'structure'] },

    runQuery: { keys: ['mod+Enter'], places: ['query', 'definition'] },
    runScript: { keys: ['mod+shift+Enter'], places: ['query'] },
    explainQuery: { keys: ['mod+shift+e'], places: ['query'] },
    cancelQuery: { keys: ['mod+.'], places: ['query'] },
    findInQuery: { keys: ['mod+f'], places: ['query'] },
} as const satisfies Record<string, Shortcut>;

export type Action = keyof typeof SHORTCUTS;
export type Keymap = Record<Action, readonly string[]>;

export const ACTIONS = Object.keys(SHORTCUTS) as Action[];
export const DEFAULT_KEYS = Object.fromEntries(
    ACTIONS.map(action => [action, SHORTCUTS[action].keys]),
) as unknown as Keymap;

/** Named the way people write them. */
const NAMES: Record<string, string> = {
    enter: 'Enter',
    escape: 'Escape',
    tab: 'Tab',
    space: ' ',
    backspace: 'Backspace',
    delete: 'Delete',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    up: 'ArrowUp',
    down: 'ArrowDown',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
};
/** Without Option: on macOS it writes another character. */
const MODIFIERS: Record<string, string> = { cmd: 'mod', ctrl: 'mod', shift: 'shift' };

/** `Cmd+Shift+T` as `mod+shift+t`. Undefined when there is no such key. */
export function parseKeys(text: string): string | undefined {
    const parts = text.toLowerCase().trim().split('+');
    const last = parts.pop() ?? '';
    const modifiers = new Set(parts.map(part => MODIFIERS[part.trim()]));
    const name = last.trim();
    const key = NAMES[name] ?? (/^f([1-9]|1[0-2])$/.test(name) ? name.toUpperCase() : name);
    if (modifiers.has(undefined as never) || !key || (key.length > 1 && key === name)) return;
    // Shift is a part of writing a symbol, not something on top of it.
    const shift = modifiers.has('shift') && (key.length > 1 || /^[a-z0-9 ]$/.test(key));
    const mod = key === 'Tab' ? 'ctrl' : 'mod';
    return [modifiers.has('mod') && mod, shift && 'shift', key].filter(Boolean).join('+');
}

/** The opposite of `parseKeys`. */
export function writeKeys(keys: string, isMac: boolean): string {
    const names = Object.fromEntries(Object.entries(NAMES).map(([name, key]) => [key, name]));
    return keys
        .split('+')
        .map(part => (part === 'mod' ? (isMac ? 'cmd' : 'ctrl') : (names[part] ?? part.toLowerCase())))
        .join('+');
}

const FIXED =
    /^(Enter|Escape|F2|\?|[1-9]|mod\+[1-9acvxzkqhm,]|mod\+shift\+z|(shift\+)?(Tab|Arrow\w+|Page\w+|Home|End))$/;

/** Keys that mean the same everywhere, in this app or in the whole system. */
export function isFixed(keys: string, vimKeys: boolean): boolean {
    return FIXED.test(keys) || (vimKeys && /^(shift\+)?[hjkl]$/.test(keys));
}

/** Another action that would answer to the same keys in the same place. */
export function conflictOf(action: Action, keys: string, keymap: Keymap): Action | undefined {
    return ACTIONS.find(other => other !== action && keymap[other].includes(keys) && meet(action, other));
}

function meet(a: Action, b: Action): boolean {
    const places: readonly Place[] = SHORTCUTS[b].places;
    return SHORTCUTS[a].places.some((x: Place) => places.some(y => overlaps(x, y) || overlaps(y, x)));
}

function overlaps(a: Place, b: Place): boolean {
    return a === b || a === 'everywhere' || (a === 'database' && b !== 'connections');
}
