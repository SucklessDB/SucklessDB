import {
    afterRenderEffect,
    ChangeDetectionStrategy,
    Component,
    computed,
    ElementRef,
    inject,
    input,
} from '@angular/core';
import type { OpenDatabase, Tab } from '@/models/open-database';
import type { TableView } from '@/models/table-tab';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';

/** Open tabs, and on the right what can be done with the active one. */
@Component({
    selector: 'sdb-tab-bar',
    templateUrl: './tab-bar.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ShortcutPipe],
    host: { class: 'flex h-[46px] flex-none border-b border-base-content/10 bg-base-200' },
})
export class TabBarComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    public readonly database = input.required<OpenDatabase>();

    protected readonly views: TableView[] = ['data', 'structure'];
    protected readonly table = computed(() => {
        const tab = this.database().active();
        return tab?.kind === 'table' ? tab : undefined;
    });
    protected readonly canExport = computed(() => {
        const tab = this.database().active();
        if (tab?.kind === 'table') return !tab.error() && tab.columns().length > 0;
        return tab?.kind === 'query' && !!tab.run()?.result()?.columns.length;
    });

    constructor() {
        afterRenderEffect(() => {
            this.database().activeId();
            this.host.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
    }

    protected filterOf(tab: Tab): string {
        return tab.kind === 'table' ? tab.filter() : '';
    }

    protected onMiddleClick(event: MouseEvent, tab: Tab) {
        if (event.button !== 1) return;
        event.preventDefault();
        this.database().close(tab);
    }
}
