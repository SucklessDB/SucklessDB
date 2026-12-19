import {
    afterRenderEffect,
    ChangeDetectionStrategy,
    Component,
    computed,
    type ElementRef,
    inject,
    input,
    linkedSignal,
    output,
    signal,
    viewChild,
} from '@angular/core';
import type { PlanStep, QueryPlan } from '@tauri-bindings';
import { count, isWasteful, keptBy, verdictOf, worstStep } from '@/models/query-plan';
import { ClipboardService } from '@/services/clipboard.service';
import { CommandService, keysOf } from '@/services/command.service';
import type { Hint } from '@/services/focus.service';
import { DurationPipe } from '@/ui-utils/duration/duration.pipe';

/** What the database does to answer a query. Starts on the step that is worth a look. */
@Component({
    selector: 'sdb-plan-view',
    templateUrl: './plan-view.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [DurationPipe],
    host: { class: 'flex flex-col' },
})
export class PlanViewComponent {
    private readonly commands = inject(CommandService);
    private readonly clipboard = inject(ClipboardService);
    private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

    public readonly plan = input.required<QueryPlan>();
    /** Why there are only estimates. */
    public readonly note = input('');
    public readonly queryWanted = output<void>();
    public readonly leftEdge = output<void>();

    protected readonly count = count;
    protected readonly keptBy = keptBy;
    protected readonly isWasteful = isWasteful;
    protected readonly verdict = computed(() => verdictOf(this.plan()));
    protected readonly selected = linkedSignal(() => {
        const worst = worstStep(this.plan());
        return worst ? this.plan().steps.indexOf(worst) : 0;
    });
    protected readonly opened = signal(false);
    private readonly totalMs = computed(() => this.plan().steps.reduce((sum, step) => sum + (step.ownMs ?? 0), 0));

    public readonly hints = computed<Hint[]>(() => [
        { keys: 'Enter', label: this.opened() ? 'close' : 'details' },
        { keys: this.commands.shown('copy'), label: 'copy original' },
        { keys: 'Esc', label: 'to the query' },
    ]);

    constructor() {
        this.commands.provide(() => [
            {
                title: 'Copy the original plan',
                group: 'Plan',
                shortcut: 'copy',
                keywords: 'explain json',
                action: true,
                run: () => this.clipboard.copy(this.plan().source),
            },
        ]);
        afterRenderEffect(() => {
            this.selected();
            this.opened();
            this.list().nativeElement.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
        });
    }

    public focus() {
        this.list().nativeElement.focus({ preventScroll: true });
    }

    protected share(step: PlanStep): number {
        return this.totalMs() ? Math.max(2, ((step.ownMs ?? 0) / this.totalMs()) * 100) : 2;
    }

    protected details(step: PlanStep): { label: string; value: string }[] {
        const isRepeated = (step.loops ?? 1) > 1;
        return [
            { label: step.table ? 'Rows read' : 'Pairs compared', value: count(step.rowsRead) },
            { label: step.rowsRead === null ? 'Rows' : 'Rows kept', value: count(step.rows) },
            { label: 'Expected rows', value: count(step.expectedRows) },
            { label: 'Repeated', value: isRepeated ? `${count(step.loops)} times` : '' },
            { label: 'Found by', value: step.condition ?? '' },
            { label: 'Filter', value: step.filter ?? '' },
        ].filter(detail => detail.value);
    }

    protected onClick(index: number) {
        this.opened.set(index !== this.selected() || !this.opened());
        this.selected.set(index);
    }

    protected onKeydown(event: KeyboardEvent) {
        if (this.runKey(event)) event.preventDefault();
    }

    private runKey(event: KeyboardEvent): boolean {
        const direction = this.commands.direction(event);
        const keys = keysOf(event);
        if (direction?.columns === -1) this.leftEdge.emit();
        else if (direction?.rows === -1 && this.selected() === 0) this.queryWanted.emit();
        else if (direction) this.move(direction.rows || direction.columns);
        else if (keys === 'Enter' || this.commands.is(event, 'rowDetail')) this.opened.update(opened => !opened);
        else if (keys === 'Escape' || this.commands.is(event, 'edit')) this.queryWanted.emit();
        else return false;
        return true;
    }

    private move(step: number) {
        if (step === 1 && this.selected() === this.plan().steps.length - 1) return;
        this.opened.set(false);
        this.selected.update(at => Math.max(0, Math.min(at + step, this.plan().steps.length - 1)));
    }
}
