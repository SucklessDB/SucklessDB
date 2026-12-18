import { effect, Injectable, signal } from '@angular/core';

export interface Settings {
    rowHeight: 'compact' | 'normal' | 'roomy';
    pageSize: number;
    nullText: string;
    vimKeys: boolean;
    confirmProduction: boolean;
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

const KEY = 'sucklessdb.settings';
const DEFAULTS: Settings = {
    rowHeight: 'normal',
    pageSize: 200,
    nullText: 'NULL',
    vimKeys: true,
    confirmProduction: true,
    sidebarWidth: 240,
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
    private readonly state = signal<Settings>(read());
    public readonly value = this.state.asReadonly();

    constructor() {
        effect(() => localStorage.setItem(KEY, JSON.stringify(this.state())));
    }

    public update(change: Partial<Settings>) {
        this.state.update(settings => ({ ...settings, ...change }));
    }
}

function read(): Settings {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    } catch {
        return DEFAULTS;
    }
}
