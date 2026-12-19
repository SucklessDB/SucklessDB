import type { DatabaseType, TlsMode } from '@tauri-bindings';

export interface ParsedUrl {
    dbType: DatabaseType;
    host: string;
    port: number;
    username: string;
    password: string;
    databaseName: string;
    /** Left out when the address does not say. */
    tls?: { mode: TlsMode };
}

export const DEFAULT_PORTS: Record<DatabaseType, number> = { PostgreSQL: 5432, MySQL: 3306 };

const TYPES: Record<string, DatabaseType> = {
    'postgres:': 'PostgreSQL',
    'postgresql:': 'PostgreSQL',
    'mysql:': 'MySQL',
    'mariadb:': 'MySQL',
};

/** Names of both servers, in lower case and with dashes. */
const TLS_MODES: Record<string, TlsMode> = {
    disable: 'disable',
    disabled: 'disable',
    allow: 'prefer',
    prefer: 'prefer',
    preferred: 'prefer',
    require: 'require',
    required: 'require',
    'verify-ca': 'verify',
    'verify-full': 'verify',
    'verify-identity': 'verify',
};

/** Reads `postgres://user:password@host:5432/database?sslmode=require`. */
export function parseConnectionUrl(text: string): ParsedUrl | undefined {
    const url = parse(text.trim());
    const dbType = TYPES[url?.protocol ?? ''];
    if (!url?.hostname || !dbType) return;
    const mode = url.searchParams.get('sslmode') ?? url.searchParams.get('ssl-mode') ?? '';
    const tls = TLS_MODES[mode.toLowerCase().replaceAll('_', '-')];
    return {
        dbType,
        host: decode(url.hostname.replace(/^\[|\]$/g, '')),
        port: url.port ? Number(url.port) : DEFAULT_PORTS[dbType],
        username: decode(url.username),
        password: decode(url.password),
        databaseName: decode(url.pathname.slice(1)),
        ...(tls && { tls: { mode: tls } }),
    };
}

function parse(text: string): URL | undefined {
    // Passwords are often pasted as they are, though these characters would end the address.
    const escaped = text.replace(/^([a-z]+:\/\/[^:@/?#]*:)(.*)(?=@)/i, (_, start, password) => {
        return start + password.replace(/[/?#]/g, encodeURIComponent);
    });
    for (const address of [text, escaped]) {
        try {
            return new URL(address);
        } catch {
            // Not an address, or only once it is escaped.
        }
    }
    return;
}

function decode(text: string): string {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}
