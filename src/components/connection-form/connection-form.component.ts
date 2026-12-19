import {
    afterNextRender,
    ChangeDetectionStrategy,
    Component,
    computed,
    ElementRef,
    inject,
    input,
    type OnInit,
    output,
    signal,
    viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { type AbstractControl, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { open } from '@tauri-apps/plugin-dialog';
import {
    type ConnectionConfig,
    commands,
    type DatabaseType,
    type SavedConnection,
    type SecretsInput,
    type TlsMode,
} from '@tauri-bindings';
import { DEFAULT_PORTS, parseConnectionUrl } from '@/models/connection-url';
import { call, isKind, messageOf } from '@/services/backend';
import { AutofocusDirective } from '@/ui-utils/autofocus/autofocus.directive';
import { KeysPipe } from '@/ui-utils/keys/keys.pipe';
import { type Segment, SegmentedComponent } from '@/ui-utils/segmented/segmented.component';

export interface ConnectionDraft {
    config: ConnectionConfig;
    secrets: SecretsInput;
    /** Connect right after saving. */
    connect: boolean;
}

type TestState = { state: 'running' } | { state: 'ok' | 'failed'; message: string };

const DATABASE_TYPES: Segment<DatabaseType>[] = [
    { value: 'PostgreSQL', label: 'PostgreSQL' },
    { value: 'MySQL', label: 'MySQL' },
];
const TLS_MODES: { value: TlsMode; label: string }[] = [
    { value: 'prefer', label: 'When the server supports it' },
    { value: 'require', label: 'Always' },
    { value: 'verify', label: 'Always, and check the certificate' },
    { value: 'disable', label: 'Never' },
];
const PORT = [Validators.required, Validators.min(1), Validators.max(65535)];

@Component({
    selector: 'connection-form',
    templateUrl: './connection-form.component.html',
    styleUrl: './connection-form.component.css',
    imports: [AutofocusDirective, KeysPipe, ReactiveFormsModule, SegmentedComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'relative block scroll-mt-10', '(keydown)': 'onKeydown($event)', '(paste)': 'onPaste($event)' },
})
export class ConnectionFormComponent implements OnInit {
    private readonly formBuilder = inject(FormBuilder);
    private readonly root = viewChild.required<ElementRef<HTMLFormElement>>('root');

    /** Left out for a new connection. */
    public readonly connection = input<SavedConnection>();
    public readonly error = input<string>();
    public readonly saved = output<ConnectionDraft>();
    public readonly cancelled = output<void>();
    public readonly deleted = output<void>();

    protected readonly databaseTypes = DATABASE_TYPES;
    protected readonly tlsModes = TLS_MODES;
    protected readonly test = signal<TestState | undefined>(undefined);

    protected readonly form = this.formBuilder.nonNullable.group({
        name: ['', Validators.required],
        dbType: ['PostgreSQL' as DatabaseType],
        host: ['', Validators.required],
        port: [DEFAULT_PORTS.PostgreSQL, PORT],
        username: ['', Validators.required],
        password: [''],
        databaseName: [''],
        isProduction: [false],
        tls: this.formBuilder.nonNullable.group({ mode: ['prefer' as TlsMode], caFile: [''] }),
        useSsh: [false],
        ssh: this.formBuilder.nonNullable.group({
            host: ['', Validators.required],
            port: [22, PORT],
            username: ['', Validators.required],
            password: [''],
            keyFile: [''],
            passphrase: [''],
        }),
    });

    private readonly values = toSignal(this.form.valueChanges, { initialValue: this.form.value });
    private readonly events = toSignal(this.form.events);
    protected readonly dbType = computed(() => this.values().dbType ?? 'PostgreSQL');
    protected readonly useSsh = computed(() => this.values().useSsh ?? false);
    protected readonly verifiesTls = computed(() => this.values().tls?.mode === 'verify');

    constructor() {
        // Under one of the last rows it would open below the edge of the window.
        const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
        afterNextRender(() => host.scrollIntoView({ block: 'nearest' }));

        const { dbType, port, useSsh, ssh } = this.form.controls;
        ssh.disable();
        useSsh.valueChanges.pipe(takeUntilDestroyed()).subscribe(on => (on ? ssh.enable() : ssh.disable()));
        dbType.valueChanges.pipe(takeUntilDestroyed()).subscribe(type => {
            // A port the user typed stays.
            if (Object.values(DEFAULT_PORTS).includes(Number(port.value))) port.setValue(DEFAULT_PORTS[type]);
        });
        this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.test.set(undefined));
    }

    public ngOnInit() {
        const config = this.connection()?.config;
        if (!config) return;
        const { ssh, tls, ...rest } = config;
        this.form.patchValue({
            ...rest,
            tls: { mode: tls?.mode ?? 'prefer', caFile: tls?.caFile ?? '' },
            useSsh: !!ssh,
            ssh: { ...ssh, keyFile: ssh?.keyFile ?? '' },
        });
    }

    /** What is wrong with a field, once the user has been there. */
    protected problem(control: AbstractControl): string {
        this.events();
        if (!control.invalid || !(control.touched || control.dirty)) return '';
        if (control.hasError('required')) return 'This field is required.';
        if (control.hasError('max')) return `Maximum number is ${control.getError('max').max}`;
        return `Minimum number is ${control.getError('min').min}`;
    }

    protected submit(connect: boolean) {
        if (this.isComplete()) this.saved.emit({ ...this.read(), connect });
    }

    protected async runTest() {
        if (!this.isComplete() || this.test()?.state === 'running') return;
        const { config, secrets } = this.read();
        const running: TestState = { state: 'running' };
        this.test.set(running);
        const result = await this.tryConnecting(config, secrets);
        // Something was typed in the meantime, so the result is about another connection.
        if (this.test() === running) this.test.set(result);
    }

    private async tryConnecting(config: ConnectionConfig, secrets: SecretsInput): Promise<TestState> {
        try {
            const info = await call(commands.testConnection(this.connection()?.id ?? null, config, secrets, null));
            return { state: 'ok', message: `Connected to ${info.version}` };
        } catch (error) {
            if (isKind(error, 'unknownHost')) {
                return {
                    state: 'failed',
                    message: `SSH host ${error.detail.host} is new. Connect to check its fingerprint.`,
                };
            }
            return { state: 'failed', message: messageOf(error) };
        }
    }

    protected async pickFile(target: 'key' | 'ca') {
        const path = await open({ title: target === 'key' ? 'Choose a private key' : 'Choose a CA certificate' });
        if (!path) return;
        if (target === 'key') this.form.controls.ssh.patchValue({ keyFile: path });
        else this.form.controls.tls.patchValue({ caFile: path });
    }

    /** A pasted connection string fills in the whole form. */
    protected onPaste(event: ClipboardEvent) {
        const parsed = parseConnectionUrl(event.clipboardData?.getData('text') ?? '');
        if (!parsed) return;
        event.preventDefault();
        this.form.patchValue({ ...parsed, name: this.form.value.name || parsed.databaseName || parsed.host });
    }

    protected onKeydown(event: KeyboardEvent) {
        const mod = event.metaKey || event.ctrlKey;
        if (event.key === 'Escape') this.cancelled.emit();
        else if (mod && event.key === 'Enter') this.submit(true);
        else if (mod && event.key === 's') this.submit(false);
        else if (event.altKey && event.key === 'Enter') this.runTest();
        else return;
        event.preventDefault();
    }

    private isComplete(): boolean {
        if (this.form.valid) return true;
        this.form.markAllAsTouched();
        this.root().nativeElement.querySelector<HTMLElement>('input.ng-invalid')?.focus();
        return false;
    }

    private read(): { config: ConnectionConfig; secrets: SecretsInput } {
        const { name, dbType, host, port, username, databaseName, isProduction, password, tls, useSsh, ssh } =
            this.form.getRawValue();
        return {
            config: {
                name: name.trim(),
                isProduction,
                dbType,
                host: host.trim(),
                port: Number(port),
                username: username.trim(),
                databaseName: databaseName.trim(),
                tls: { mode: tls.mode, caFile: (tls.mode === 'verify' && tls.caFile.trim()) || null },
                ssh: useSsh
                    ? {
                          host: ssh.host.trim(),
                          port: Number(ssh.port),
                          username: ssh.username.trim(),
                          keyFile: ssh.keyFile.trim() || null,
                      }
                    : null,
            },
            secrets: {
                password: this.secret(password),
                sshPassword: this.secret(ssh.password),
                sshPassphrase: this.secret(ssh.passphrase),
            },
        };
    }

    /** Null keeps the stored one. A new connection has none, so there empty means empty. */
    private secret(typed: string): string | null {
        return typed || (this.connection() ? null : '');
    }
}
