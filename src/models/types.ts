import type { DatabaseType, OnDelete } from '@tauri-bindings';

/** Offered while typing. Any other type the database knows works too. */
export const COLUMN_TYPES: Record<DatabaseType, readonly string[]> = {
    PostgreSQL: [
        'bigint',
        'integer',
        'text',
        'varchar(255)',
        'numeric(12,2)',
        'boolean',
        'date',
        'timestamptz',
        'uuid',
        'jsonb',
        'double precision',
        'bytea',
    ],
    MySQL: [
        'bigint',
        'int',
        'varchar(255)',
        'text',
        'decimal(12,2)',
        'tinyint(1)',
        'date',
        'datetime',
        'timestamp',
        'json',
        'double',
        'blob',
    ],
};

export const ON_DELETE = ['no action', 'restrict', 'cascade', 'set null'] as const satisfies OnDelete[];
