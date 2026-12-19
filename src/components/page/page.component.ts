import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { CommandService } from '@/services/command.service';

/** A screen of its own, such as settings. Escape goes back to where it was opened. */
@Component({
    selector: 'sdb-page',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'flex h-full flex-col' },
    template: `
        <div class="h-10 flex-none" data-tauri-drag-region></div>
        <div class="min-h-0 flex-1 overflow-auto">
            <div class="mx-auto grid max-w-2xl gap-8 px-6 pb-10">
                <header class="flex items-center justify-between">
                    <h1 class="text-lg font-medium">{{ title() }}</h1>
                    <button type="button" class="btn btn-ghost btn-sm" (click)="location.back()">Close <kbd class="kbd kbd-xs">Esc</kbd></button>
                </header>
                <ng-content />
            </div>
        </div>
    `,
})
export class PageComponent {
    protected readonly location = inject(Location);
    public readonly title = input.required<string>();

    constructor() {
        inject(CommandService).provide(() => [
            { title: 'Back', group: 'Commands', keys: 'Escape', quiet: true, run: () => this.location.back() },
        ]);
    }
}
