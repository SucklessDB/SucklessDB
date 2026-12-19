import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { highlightCode } from '@lezer/highlight';
import type { DatabaseType } from '@tauri-bindings';
import { StyleModule } from 'style-mod';
import { DIALECTS, SQL_COLORS } from './sql-language';

interface Part {
    text: string;
    classes: string;
}

/** SQL to read, coloured like in the editor. */
@Component({
    selector: 'sdb-sql-code',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'block' },
    template: `<pre
        class="font-mono text-[13px] leading-[21px] break-words whitespace-pre-wrap select-text"
    >@for (part of parts(); track $index) {<span [class]="part.classes">{{ part.text }}</span>}</pre>`,
})
export class SqlCodeComponent {
    public readonly sql = input.required<string>();
    public readonly dialect = input.required<DatabaseType>();

    protected readonly parts = computed(() => {
        const parts: Part[] = [];
        const tree = DIALECTS[this.dialect()].language.parser.parse(this.sql());
        highlightCode(
            this.sql(),
            tree,
            SQL_COLORS,
            (text, classes) => parts.push({ text, classes }),
            () => parts.push({ text: '\n', classes: '' }),
        );
        return parts;
    });

    constructor() {
        // The editor does this by itself, but it may never have been opened.
        if (SQL_COLORS.module) StyleModule.mount(document, SQL_COLORS.module);
    }
}
