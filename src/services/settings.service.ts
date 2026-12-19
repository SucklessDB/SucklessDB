import { computed, effect, Injectable, inject, signal } from '@angular/core';
import type { Config } from '@/models/config';
import { ConfigService } from './config.service';

/** What the app remembers by itself, so things stay the way the user left them. */
interface Remembered {
    sidebarWidth: number;
    editorHeight: number;
    /** Open sections of the sidebar. A missing one uses its default. */
    sections: Record<string, boolean>;
    /** Column widths by connection, database and table. */
    columnWidths: Record<string, Record<string, number>>;
    exportFormat: 'csv' | 'sql';
    csvSeparator: string;
    csvHeader: boolean;
    exportCreateTable: boolean;
}

/** Together with what the user wrote into `settings.json`. */
export type Settings = Remembered & Config;

const KEY = 'sucklessdb.settings';
const DEFAULTS: Remembered = {
    sidebarWidth: 270,
    editorHeight: 180,
    sections: {},
    columnWidths: {},
    exportFormat: 'csv',
    csvSeparator: ',',
    csvHeader: true,
    exportCreateTable: true,
};

export const ROW_HEIGHTS: Record<Settings['rowHeight'], number> = { compact: 24, normal: 30, roomy: 38 };

@Injectable({ providedIn: 'root' })
export class SettingsService {
    private readonly config = inject(ConfigService).config;
    private readonly state = signal<Remembered>(read());
    public readonly value = computed<Settings>(() => ({ ...this.state(), ...this.config() }));

    constructor() {
        effect(() => localStorage.setItem(KEY, JSON.stringify(this.state())));
    }

    public update(change: Partial<Remembered>) {
        this.state.update(settings => ({ ...settings, ...change }));
    }
}

function read(): Remembered {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    } catch {
        return DEFAULTS;
    }
}
