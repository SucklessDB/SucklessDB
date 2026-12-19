import { Injectable, inject, signal } from '@angular/core';
import { commands } from '@tauri-bindings';
import { type Config, configTemplate, DEFAULT_CONFIG, parseConfig } from '@/models/config';
import { ToastService } from '@/ui-utils/toast/toast.service';
import { call, messageOf } from './backend';
import { IS_MAC } from './platform';

/** The last text without a mistake, for a start with a broken file. */
const LAST_VALID = 'sucklessdb.config';
/** Where older versions kept the same options, next to what the app remembers by itself. */
const OLD_SETTINGS = 'sucklessdb.settings';

/** `settings.json`. Another program can change it too, so it is read again whenever the user comes back. */
@Injectable({ providedIn: 'root' })
export class ConfigService {
    private readonly toasts = inject(ToastService);
    private readonly current = signal<Config>(DEFAULT_CONFIG);
    public readonly config = this.current.asReadonly();
    public readonly path = signal('');
    /** What is in the file. */
    public readonly text = signal('');
    /** What is in the editor when it differs. Stays here while the user is somewhere else. */
    public readonly draft = signal<string | undefined>(undefined);

    constructor() {
        window.addEventListener('focus', () => this.load());
    }

    /** Never fails: the app has to start with any file, and also without one. */
    public async load() {
        try {
            const { path, text } = await call(commands.readSettings());
            this.path.set(path.replace(/^\/(Users|home)\/[^/]+/, '~'));
            if (text === null) await this.create();
            else if (text !== this.text()) this.apply(text);
        } catch (error) {
            this.toasts.toast('alert-error', messageOf(error));
        }
    }

    /** Only a text without a mistake should get here. */
    public async save(text: string) {
        await call(commands.writeSettings(text));
        this.apply(text);
        this.draft.set(undefined);
    }

    private apply(text: string) {
        this.text.set(text);
        const { config, problem } = parseConfig(text);
        if (config) {
            this.current.set(config);
            localStorage.setItem(LAST_VALID, text);
            return;
        }
        const last = parseConfig(localStorage.getItem(LAST_VALID) ?? '').config;
        if (last) this.current.set(last);
        this.toasts.toast('alert-error', `settings.json, line ${problem.line}: ${problem.message}`);
    }

    private async create() {
        const old = JSON.parse(localStorage.getItem(OLD_SETTINGS) ?? '{}');
        const options = Object.keys(DEFAULT_CONFIG).filter(name => name !== 'keys' && name in old);
        const kept = Object.fromEntries(options.map(name => [name, old[name]]));
        const text = configTemplate({ ...DEFAULT_CONFIG, ...kept }, IS_MAC);
        await this.save(text);
        for (const name of options) delete old[name];
        if (options.length) localStorage.setItem(OLD_SETTINGS, JSON.stringify(old));
    }
}
