import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FocusService } from '@/services/focus.service';

/** The bottom line: the state of the open tab on the left, keys that work right now on the right. */
@Component({
    selector: 'sdb-status-bar',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: {
        class: 'flex items-center gap-4 overflow-hidden whitespace-nowrap border-t border-base-content/10 bg-base-200 px-3 text-[13px] text-base-content/60',
    },
    template: `
        <ng-content />
        <span class="flex-1"></span>
        @for (hint of focus.hints(); track hint.keys) {
            <span><kbd class="kbd kbd-sm">{{ hint.keys }}</kbd> {{ hint.label }}</span>
        }
    `,
})
export class StatusBarComponent {
    protected readonly focus = inject(FocusService);
}
