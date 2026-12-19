import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PageComponent } from '@/components/page/page.component';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';

interface Section {
    title: string;
    shortcuts: [keys: string[], description: string][];
}

const SECTIONS: Section[] = [
    {
        title: 'Everywhere',
        shortcuts: [
            [['mod+k'], 'Search or run any command'],
            [['mod+,'], 'Settings'],
            [['Escape'], 'Back: close a panel, go to the sidebar, then to connections'],
            [['shift+0'], 'All connections'],
            [['shift+x'], 'Disconnect'],
            [['?'], 'This list'],
        ],
    },
    {
        title: 'Connections',
        shortcuts: [
            [['Enter'], 'Connect'],
            [['e'], 'Edit'],
            [['n'], 'New connection'],
            [['Backspace'], 'Delete'],
        ],
    },
    {
        title: 'Sidebar',
        shortcuts: [
            [['s', 'mod+0'], 'Go to the sidebar'],
            [['Enter'], 'Open'],
            [['mod+Enter'], 'Open in a new tab'],
            [['n'], 'New table, view or whatever is selected'],
            [['e'], 'Edit the structure or definition'],
            [['Backspace'], 'Drop'],
        ],
    },
    {
        title: 'Tabs',
        shortcuts: [
            [['1', 'mod+1'], 'Go to the first tab, and so on up to 9'],
            [['mod+ArrowLeft', 'mod+ArrowRight'], 'Previous and next tab'],
            [['ctrl+shift+Tab', 'ctrl+Tab'], 'The same, also while writing'],
            [['q', 'mod+t'], 'New query'],
            [['n'], 'Same table in another tab'],
            [['x', 'mod+w'], 'Close'],
            [['shift+t', 'mod+shift+t'], 'Reopen the last closed one'],
            [['d'], 'Switch between data and structure'],
        ],
    },
    {
        title: 'Rows',
        shortcuts: [
            [['f'], 'Filter'],
            [['Enter'], 'Edit the cell'],
            [['mod+Backspace'], 'Set to NULL'],
            [['Space'], 'Row detail'],
            [['o'], 'Open the linked row'],
            [['t'], 'Sort by the column'],
            [['y'], 'Copy the cell or the selected rows'],
            [['a'], 'Add a row'],
            [['shift+a'], 'Duplicate the row'],
            [['Backspace'], 'Delete the selected rows'],
            [['u'], 'Undo the last change'],
            [['mod+s'], 'Review and save changes'],
            [['mod+e'], 'Export'],
            [['c'], 'Copy rows to another database'],
            [['r'], 'Read the rows again'],
        ],
    },
    {
        title: 'SQL',
        shortcuts: [
            [['mod+Enter'], 'Run the selection or the statement under the cursor'],
            [['mod+shift+Enter'], 'Run everything'],
            [['Escape', 'mod+.'], 'Stop the running query'],
            [['Escape'], 'Go to the results'],
            [['Enter', 'e'], 'Back from the results to the query'],
            [['mod+f'], 'Find in the query'],
            [['mod+g', 'mod+shift+g'], 'Next and previous match'],
            [['mod+/'], 'Comment out the line'],
        ],
    },
];

@Component({
    selector: 'sdb-shortcuts',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [KeysPipe, PageComponent],
    template: `
        <sdb-page title="Keyboard shortcuts">
            @for (section of sections; track section.title) {
                <section>
                    <h2 class="pb-2 text-base-content/60">{{ section.title }}</h2>
                    <dl class="grid grid-cols-[9rem_1fr] gap-y-2">
                        @for (shortcut of section.shortcuts; track $index) {
                            <dt>
                                @for (keys of shortcut[0]; track keys) {
                                    <kbd class="kbd kbd-sm mr-1">{{ keys | keys }}</kbd>
                                }
                            </dt>
                            <dd>{{ shortcut[1] }}</dd>
                        }
                    </dl>
                </section>
            }
        </sdb-page>
    `,
})
export class ShortcutsComponent {
    protected readonly sections = SECTIONS;
}
