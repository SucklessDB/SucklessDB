import {
    afterRenderEffect,
    ChangeDetectionStrategy,
    Component,
    computed,
    type ElementRef,
    inject,
    signal,
    viewChild,
} from '@angular/core';
import { type Command, CommandService } from '@/services/command.service';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';
import { search } from './search';

const LISTED_PER_GROUP = 8;
const MAX_RESULTS = 80;

interface Item {
    command: Command;
    /** Set on the first item of a group. */
    heading?: string;
    /** Set on the last listed item of a group that has more. */
    hidden?: number;
}

/** Cmd+K: every place and every action, found by typing. */
@Component({
    selector: 'sdb-command-palette',
    templateUrl: './command-palette.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [KeysPipe],
})
export class CommandPaletteComponent {
    protected readonly service = inject(CommandService);
    private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

    protected readonly query = signal('');
    protected readonly selected = signal(0);
    private readonly actionsOnly = computed(() => this.query().startsWith('>'));
    private readonly text = computed(() => this.query().replace(/^>/, '').trim().toLowerCase());

    protected readonly items = computed<Item[]>(() => {
        if (!this.service.paletteOpen()) return [];
        const all = this.service.commands().filter(c => !this.actionsOnly() || c.action);
        if (this.text())
            return search(all, this.text())
                .slice(0, MAX_RESULTS)
                .map(command => ({ command }));

        const groups = groupBy(all.filter(c => !c.quiet || this.actionsOnly()));
        return [...groups].flatMap(([heading, commands]) => {
            const listed = commands[0].action ? commands : commands.slice(0, LISTED_PER_GROUP);
            return listed.map((command, i) => ({
                command,
                heading: i === 0 ? heading : undefined,
                hidden: i === listed.length - 1 ? commands.length - listed.length : 0,
            }));
        });
    });

    constructor() {
        afterRenderEffect(() => {
            const dialog = this.dialog().nativeElement;
            const open = this.service.paletteOpen();
            if (open && !dialog.open) dialog.showModal();
            if (!open && dialog.open) dialog.close();
        });
        afterRenderEffect(() => {
            this.selected();
            this.dialog().nativeElement.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
        });
    }

    protected type(query: string) {
        this.query.set(query);
        this.selected.set(0);
    }

    protected onKeydown(event: KeyboardEvent) {
        const step =
            { ArrowDown: 1, ArrowUp: -1 }[event.key] ?? (event.ctrlKey ? { n: 1, p: -1 }[event.key] : undefined);
        const count = this.items().length;
        if (step && count) {
            event.preventDefault();
            this.selected.update(i => (i + step + count) % count);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            this.choose(this.items()[this.selected()], event.metaKey || event.ctrlKey);
        } else if (event.key === 'Escape') {
            // The dialog would say it is closed a moment later, and the next key would get lost.
            event.preventDefault();
            this.closed();
            this.dialog().nativeElement.close();
        }
    }

    protected choose(item: Item | undefined, newTab: boolean) {
        if (!item) return;
        this.closed();
        this.dialog().nativeElement.close();
        item.command.run({ newTab });
    }

    protected onBackdropClick(event: MouseEvent) {
        if (event.target === event.currentTarget) this.dialog().nativeElement.close();
    }

    protected closed() {
        this.service.paletteOpen.set(false);
        this.type('');
    }
}

/** In the order groups first appear. */
function groupBy(commands: readonly Command[]): Map<string, Command[]> {
    const groups = new Map<string, Command[]>();
    for (const command of commands) {
        const group = groups.get(command.group);
        if (group) group.push(command);
        else groups.set(command.group, [command]);
    }
    return groups;
}
