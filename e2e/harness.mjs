// Starts the real backend behind the built frontend and drives both with Chrome.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

export const SERVERS = {
    PostgreSQL: { port: 55432, username: 'postgres', password: 'secret', admin: 'postgres', quote: '"' },
    MySQL: { port: 53306, username: 'root', password: 'secret', admin: 'mysql', quote: '`' },
};

/** Stands in for the part of the window that Tauri provides. */
function tauriShim() {
    window.savedFile = undefined;
    window.isTauri = true;
    const callbacks = [];
    let isFullscreen = false;
    let onResized;
    let onCloseRequested;
    window.isClosed = false;
    window.requestClose = () => onCloseRequested({ event: 'tauri://close-requested', id: 1, payload: null });
    window.setFullscreen = value => {
        isFullscreen = value;
        onResized?.({ event: 'tauri://resize', id: 1, payload: { width: 1, height: 1 } });
    };
    window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
        transformCallback: callback => callbacks.push(callback) - 1,
        async invoke(command, args) {
            if (command === 'plugin:window|is_fullscreen') return isFullscreen;
            if (command === 'plugin:event|listen') {
                if (args.event === 'tauri://resize') onResized = callbacks[args.handler];
                if (args.event === 'tauri://close-requested') onCloseRequested = callbacks[args.handler];
                return 1;
            }
            if (command === 'plugin:window|destroy') return void (window.isClosed = true);
            const response = await fetch(`/invoke/${command}`, { method: 'POST', body: JSON.stringify(args ?? {}) });
            const answer = await response.json();
            if (!response.ok) throw answer;
            return answer;
        },
    };
}

/** Exports are saved to the folder `saveTo` without asking. */
export async function start(port, saveTo = '') {
    const bridge = spawn(`${ROOT}/src-tauri/target/debug/examples/e2e_bridge`, [String(port)], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, SAVE_TO: saveTo },
    });
    await new Promise((resolve, reject) => {
        createInterface({ input: bridge.stdout }).once('line', resolve);
        bridge.once('exit', code => reject(new Error(`The bridge ended with ${code}. Build it first.`)));
    });
    const url = `http://127.0.0.1:${port}`;
    const browser = await chromium.launch({ channel: 'chrome' });
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
    await context.addInitScript(tauriShim);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const problems = [];
    page.on('pageerror', error => problems.push(error.stack ?? error.message));
    page.on('console', message => message.type() === 'error' && !/400 \(Bad Request\)/.test(message.text()) && problems.push(message.text()));

    const invoke = async (command, args) => {
        const response = await fetch(`${url}/invoke/${command}`, { method: 'POST', body: JSON.stringify(args) });
        const answer = await response.json();
        if (!response.ok) throw new Error(`${command}: ${JSON.stringify(answer)}`);
        return answer;
    };
    return {
        page,
        url,
        problems,
        invoke,
        key: keys => page.keyboard.press(keys.replace('Mod', MOD)),
        type: text => page.keyboard.type(text),
        async stop() {
            await browser.close();
            bridge.kill();
        },
    };
}

export async function addConnection({ invoke }, dbType, name, { databaseName = '', isProduction = false } = {}) {
    const { port, username, password } = SERVERS[dbType];
    const config = { name, isProduction, dbType, host: '127.0.0.1', port, username, databaseName, tls: { mode: 'prefer', caFile: null }, ssh: null };
    return invoke('save_connection', { id: null, config, secrets: { password, sshPassword: null, sshPassphrase: null } });
}

/** Runs statements outside of the app, to prepare data and to check what really was written. */
export async function database(app, dbType) {
    const id = await addConnection(app, dbType, 'setup');
    await app.invoke('connect', { id, trustedHost: null });
    const run = async (name, sql) => {
        const at = { connection: id, database: name };
        const { rows } = await app.invoke('run_query', { at, runId: 'setup', sql, limit: 1000, readOnly: false });
        return rows;
    };
    return {
        run,
        async create(name) {
            const force = dbType === 'PostgreSQL' ? ' with (force)' : '';
            await run(SERVERS[dbType].admin, `drop database if exists ${name}${force}`);
            await run(SERVERS[dbType].admin, `create database ${name}`);
        },
        async forget() {
            await app.invoke('delete_connection', { id });
        },
    };
}
