import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FocusService } from '@/services/focus.service';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';

/** The bottom line: the state of the open tab on the left, keys that work right now on the right. */
@Component({
    selector: 'sdb-status-bar',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [KeysPipe, RouterLink],
    host: {
        class: 'flex items-center gap-4 overflow-hidden whitespace-nowrap border-t border-base-content/10 bg-base-200 px-3 text-[13px] text-base-content/60',
    },
    template: `
        <ng-content />
        <span class="flex-1"></span>
        @for (hint of focus.hints(); track hint.keys) {
            <span><kbd class="kbd kbd-sm">{{ hint.keys }}</kbd> {{ hint.label }}</span>
        }
        @if (!inSettings) {
            <button type="button" class="cursor-pointer hover:text-base-content" tabindex="-1" routerLink="/settings">
                <kbd class="kbd kbd-sm">{{ 'mod+,' | keys }}</kbd> settings
            </button>
        }
    `,
})
export class StatusBarComponent {
    protected readonly focus = inject(FocusService);
    /** Every screen has a bar of its own, so this never changes. */
    protected readonly inSettings = inject(Router).url === '/settings';
}
