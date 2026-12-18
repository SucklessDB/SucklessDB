import type { AppError, Result } from '@tauri-bindings';

/** A failed command. `detail.kind` says what went wrong. */
export class BackendError extends Error {
    constructor(public readonly detail: AppError) {
        super(describe(detail));
    }
}

/** Unwraps a command, so callers use plain `await` and `catch`. */
export async function call<T>(command: Promise<Result<T, AppError>>): Promise<T> {
    const result = await command;
    if (result.status === 'error') throw new BackendError(result.error);
    return result.data;
}

export function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function isKind<K extends AppError['kind']>(
    error: unknown,
    kind: K,
): error is BackendError & { detail: Extract<AppError, { kind: K }> } {
    return error instanceof BackendError && error.detail.kind === kind;
}

function describe(error: AppError): string {
    if (error.kind === 'unknownHost') return `Unknown SSH host ${error.host}`;
    if (error.kind === 'cancelled') return 'Cancelled';
    if (error.kind === 'query') return [error.message, error.detail, error.hint].filter(Boolean).join('\n');
    return error.message;
}
