import { booleanAttribute, ChangeDetectionStrategy, Component, input, model } from '@angular/core';

export interface Segment<T extends string> {
    value: T;
    label: string;
    disabled?: boolean;
}

/** A few choices side by side, all visible. Radio buttons underneath, so arrow keys work. */
@Component({
    selector: 'sdb-segmented',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div
            class="gap-0.5 rounded-field bg-base-100 p-0.5"
            [class]="stretch() ? 'grid h-[38px] auto-cols-fr grid-flow-col' : 'flex w-fit flex-wrap'"
            role="radiogroup"
            [attr.aria-label]="label()"
        >
            @for (option of options(); track option.value) {
                <label
                    class="relative grid min-h-7 cursor-pointer place-items-center rounded px-2.5 text-base-content/60 outline-primary hover:text-base-content has-checked:bg-base-300 has-checked:text-base-content has-focus-visible:outline-2 has-disabled:cursor-default has-disabled:opacity-40"
                >
                    <input
                        type="radio"
                        class="sr-only"
                        [name]="name"
                        [value]="option.value"
                        [checked]="option.value === value()"
                        [disabled]="option.disabled ?? false"
                        (change)="value.set(option.value)"
                    />
                    {{ option.label }}
                </label>
            }
        </div>
    `,
})
export class SegmentedComponent<T extends string> {
    public readonly label = input.required<string>();
    public readonly options = input.required<readonly Segment<T>[]>();
    public readonly value = model.required<T>();
    /** As wide and high as the fields around it. */
    public readonly stretch = input(false, { transform: booleanAttribute });

    protected readonly name = crypto.randomUUID();
}
