import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
    selector: 'sdb-logo',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'flex-none' },
    template: `
        <svg class="w-[22px] fill-base-content" viewBox="0 0 32 28" aria-hidden="true">
            <rect x="2" y="1" width="20" height="7" rx="3.5" />
            <rect class="fill-primary" x="10" y="10.5" width="20" height="7" rx="3.5" />
            <rect x="2" y="20" width="20" height="7" rx="3.5" />
        </svg>
    `,
})
export class LogoComponent {}
