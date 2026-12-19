import { Injectable, signal } from '@angular/core';

export type ToastType = 'alert-info' | 'alert-warning' | 'alert-error' | 'alert-success';

export interface Toast {
    id: string;
    type: ToastType;
    message: string;
}

@Injectable({ providedIn: 'root' })
export class ToastService {
    public readonly toasts = signal<Toast[]>([]);

    /** Errors stay longer, as they have to be read. */
    public toast(type: ToastType, message: string, expiration = type === 'alert-error' ? 8_000 : 2_500) {
        const toast: Toast = { type, message, id: crypto.randomUUID() };
        // The same message again only stays longer.
        this.toasts.update(toasts => [...toasts.filter(t => t.message !== message), toast]);
        setTimeout(() => this.dismiss(toast.id), expiration);
    }

    public dismiss(id: string) {
        this.toasts.update(toasts => toasts.filter(t => t.id !== id));
    }
}
