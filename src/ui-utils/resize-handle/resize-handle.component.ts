import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** A thin line that changes a size when dragged. Wider to grab than it looks. */
@Component({
    selector: 'sdb-resize-handle',
    template: '',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: {
        class: 'absolute z-20 touch-none select-none after:absolute after:bg-transparent hover:after:bg-primary active:after:bg-primary',
        '[class]': "axis() === 'x' ? horizontal : vertical",
        '(pointerdown)': 'start($event)',
        '(dblclick)': 'reset.emit(); $event.stopPropagation()',
        '(click)': '$event.stopPropagation()',
    },
})
export class ResizeHandleComponent {
    public readonly axis = input<'x' | 'y'>('x');
    public readonly size = input.required<number>();
    public readonly min = input(48);
    public readonly max = input(Number.POSITIVE_INFINITY);
    public readonly resized = output<number>();
    public readonly reset = output<void>();

    protected readonly horizontal =
        'inset-y-0 -right-1 w-2 cursor-col-resize after:inset-y-0 after:left-[3px] after:w-0.5';
    protected readonly vertical =
        'inset-x-0 -bottom-1 h-2 cursor-row-resize after:inset-x-0 after:top-[3px] after:h-0.5';

    protected start(event: PointerEvent) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const handle = event.currentTarget as HTMLElement;
        const position = (e: PointerEvent) => (this.axis() === 'x' ? e.clientX : e.clientY);
        const [from, size] = [position(event), this.size()];
        const move = (e: PointerEvent) =>
            this.resized.emit(Math.round(Math.max(this.min(), Math.min(this.max(), size + position(e) - from))));
        handle.setPointerCapture(event.pointerId);
        handle.addEventListener('pointermove', move);
        handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', move), {
            once: true,
        });
    }
}
