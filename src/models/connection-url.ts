import type { DatabaseType } from '@tauri-bindings';

export interface ParsedUrl {
    dbType: DatabaseType;
    host: string;
    port: number;
    username: string;
    password: string;
    databaseName: string;
}

export const DEFAULT_PORTS: Record<DatabaseType, number> = { PostgreSQL: 5432, MySQL: 3306 };

const URL_PATTERN =
    /^(postgres(?:ql)?|mysql|mariadb):\/\/(?:([^:@/]*)(?::([^@]*))?@)?([^:/?#]+)(?::(\d+))?(?:\/([^?#]*))?/i;

/** Reads `postgres://user:password@host:5432/database`. */
export function parseConnectionUrl(text: string): ParsedUrl | undefined {
    const match = text.trim().match(URL_PATTERN);
    if (!match) return;
    const [, scheme, username, password, host, port, database] = match;
    const dbType = /^postgres/i.test(scheme) ? 'PostgreSQL' : 'MySQL';
    return {
        dbType,
        host,
        port: port ? Number(port) : DEFAULT_PORTS[dbType],
        username: decode(username),
        password: decode(password),
        databaseName: decode(database),
    };
}

function decode(text = ''): string {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}
