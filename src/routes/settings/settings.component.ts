import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, viewChild } from '@angular/core';
import { ConfigEditorComponent } from '@/components/config-editor/config-editor.component';
import { StatusBarComponent } from '@/components/status-bar/status-bar.component';
import { parseConfig } from '@/models/config';
import { messageOf } from '@/services/backend';
import { CommandService } from '@/services/command.service';
import { ConfigService } from '@/services/config.service';
import { FocusService } from '@/services/focus.service';
import { ShortcutPipe } from '@/ui-utils/keys/shortcut.pipe';
import { ToastService } from '@/ui-utils/toast/toast.service';

/** `settings.json` right in the app. Escape goes back to where it was opened. */
@Component({
    selector: 'sdb-settings',
    templateUrl: './settings.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ConfigEditorComponent, ShortcutPipe, StatusBarComponent],
    host: { class: 'flex h-full flex-col' },
})
export class SettingsComponent {
    private readonly location = inject(Location);
    private readonly toasts = inject(ToastService);
    private readonly commands = inject(CommandService);
    protected readonly service = inject(ConfigService);
    private readonly editor = viewChild.required(ConfigEditorComponent);

    protected readonly text = computed(() => this.service.draft() ?? this.service.text());
    protected readonly problem = computed(() => parseConfig(this.text()).problem);
    protected readonly onEntered = inject(FocusService).register(
        'main',
        () => this.start(),
        () => [
            { keys: this.commands.shown('save', true), label: 'save' },
            { keys: 'Esc', label: 'close' },
        ],
    );

    constructor() {
        const group = 'settings.json';
        this.commands.provide(() => [
            { title: 'Save settings', group, shortcut: 'save', action: true, run: () => this.save() },
            { title: 'Close settings', group, keys: ['Escape'], action: true, run: () => this.close() },
        ]);
    }

    protected start() {
        this.editor().goTo(this.problem()?.offset ?? 0);
    }

    protected write(text: string) {
        this.service.draft.set(text === this.service.text() ? undefined : text);
    }

    /** A file with a mistake would not be used, so it is not written either. */
    protected async save() {
        const problem = this.problem();
        const draft = this.service.draft();
        if (problem) return this.editor().goTo(problem.offset);
        if (draft === undefined) return;
        try {
            await this.service.save(draft);
        } catch (error) {
            this.toasts.toast('alert-error', messageOf(error));
        }
    }

    protected close() {
        if (this.service.draft() !== undefined)
            this.toasts.toast('alert-warning', 'Settings are not saved yet. Open them again to finish.', 5_000);
        this.location.back();
    }
}
