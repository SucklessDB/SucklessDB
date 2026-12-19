import type { SavedConnection } from '@tauri-bindings';
import { plural } from '@/models/names';
import type { Command } from './command.service';
import type { WorkspaceService } from './workspace.service';

/** Says what would be lost, and then no single key does it. */
export function disconnectCommand(workspace: WorkspaceService, connection: SavedConnection, name = ''): Command {
    const unsaved = workspace.unsavedCount(connection.id);
    const title = ['Disconnect', name].filter(Boolean).join(' ');
    return {
        title: unsaved ? `${title} and lose ${plural(unsaved, 'unsaved change')}` : title,
        group: 'Commands',
        shortcut: unsaved ? undefined : 'disconnect',
        keywords: 'close',
        action: true,
        run: () => workspace.disconnect(connection.id),
    };
}
