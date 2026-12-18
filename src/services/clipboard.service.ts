import { Injectable, inject } from '@angular/core';
import { ToastService } from '@/ui-utils/toast/toast.service';

@Injectable({ providedIn: 'root' })
export class ClipboardService {
    private readonly toasts = inject(ToastService);

    public async copy(text: string, what = 'Copied') {
        try {
            await navigator.clipboard.writeText(text);
            this.toasts.toast('alert-info', what);
        } catch {
            this.toasts.toast('alert-error', 'The clipboard is not available');
        }
    }
}
