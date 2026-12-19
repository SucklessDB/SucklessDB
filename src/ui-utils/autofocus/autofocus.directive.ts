import { afterNextRender, Directive, ElementRef, inject, input } from '@angular/core';

/** Takes the focus, and selects the text, when it appears. */
@Directive({ selector: '[sdbAutofocus]' })
export class AutofocusDirective {
    /** `false` leaves the focus alone. */
    public readonly sdbAutofocus = input<boolean | ''>('');

    constructor() {
        const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
        afterNextRender(() => {
            if (this.sdbAutofocus() === false) return;
            element.focus();
            if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) element.select();
        });
    }
}
