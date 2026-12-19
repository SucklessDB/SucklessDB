import { inject, Pipe, type PipeTransform } from '@angular/core';
import type { Action } from '@/models/shortcuts';
import { CommandService } from '@/services/command.service';

/** Keys of an action as they are set right now, or nothing. In brackets they can follow a title. */
@Pipe({ name: 'shortcut', pure: false })
export class ShortcutPipe implements PipeTransform {
    private readonly commands = inject(CommandService);

    public transform(action: Action, inBrackets = false): string {
        const keys = this.commands.shown(action);
        return inBrackets && keys ? ` (${keys})` : keys;
    }
}
