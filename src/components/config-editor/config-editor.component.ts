import {
    afterNextRender,
    ChangeDetectionStrategy,
    Component,
    DestroyRef,
    ElementRef,
    effect,
    inject,
    model,
    output,
} from '@angular/core';
import { syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { SQL_COLORS } from '@/components/sql-code/sql-language';
import { editorSetup, errorMark } from '@/components/sql-editor/editor-setup';
import { parseConfig } from '@/models/config';
import { CommandService } from '@/services/command.service';
import { CONFIG_LANGUAGE } from './config-language';

const PROBLEM = EditorView.decorations.compute(['doc'], state =>
    errorMark(state, parseConfig(state.doc.toString()).problem?.offset),
);

/** The text of `settings.json`. A mistake is underlined as soon as it is written. */
@Component({
    selector: 'sdb-config-editor',
    template: '',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'block min-h-0 overflow-hidden' },
})
export class ConfigEditorComponent {
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly commands = inject(CommandService);
    public readonly text = model.required<string>();
    public readonly left = output<void>();
    public readonly ready = output<void>();
    private view?: EditorView;

    constructor() {
        const destroyRef = inject(DestroyRef);
        afterNextRender(() => {
            const view = new EditorView({
                doc: this.text(),
                parent: this.host,
                extensions: [
                    editorSetup({ label: 'Settings', commands: this.commands, leave: () => this.left.emit() }),
                    CONFIG_LANGUAGE,
                    syntaxHighlighting(SQL_COLORS),
                    PROBLEM,
                    EditorView.updateListener.of(u => u.docChanged && this.text.set(u.state.doc.toString())),
                ],
            });
            this.view = view;
            destroyRef.onDestroy(() => view.destroy());
            this.ready.emit();
        });
        // Changed by another program.
        effect(() => {
            const text = this.text();
            const view = this.view;
            if (view && text !== view.state.doc.toString())
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
        });
    }

    /** Puts the cursor there. */
    public goTo(offset: number) {
        const { view } = this;
        if (!view) return;
        view.focus();
        const anchor = Math.min(offset, view.state.doc.length);
        view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
    }
}
