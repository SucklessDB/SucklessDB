import { booleanAttribute, ChangeDetectionStrategy, Component, input, model } from '@angular/core';

/** A labelled checkbox for forms driven by signals. */
@Component({
    selector: 'sdb-checkbox',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <label class="flex w-fit cursor-pointer items-center gap-2 has-disabled:cursor-default has-disabled:opacity-50">
            <input
                #box
                type="checkbox"
                class="checkbox checkbox-sm checkbox-primary"
                [checked]="checked()"
                [disabled]="disabled()"
                (change)="checked.set(box.checked)"
            />
            <ng-content />
        </label>
    `,
})
export class CheckboxComponent {
    public readonly checked = model.required<boolean>();
    public readonly disabled = input(false, { transform: booleanAttribute });
}
