import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ToastService } from './toast.service';

@Component({
    selector: 'sdb-toast',
    templateUrl: './toast.component.html',
    styleUrl: './toast.component.css',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [NgClass],
})
export class ToastComponent {
    private readonly service = inject(ToastService);
    public readonly toasts = this.service.toasts;

    protected dismiss(id: string) {
        this.service.dismiss(id);
    }
}
