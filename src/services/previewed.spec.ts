import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { previewed } from './previewed';

describe('previewed', () => {
    it('is ready only for the change it shows', async () => {
        TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
        const change = signal<string | undefined>('a');
        const answers = new Map<string, (statements: string[]) => void>();
        const preview = TestBed.runInInjectionContext(() =>
            previewed(change, asked => new Promise<string[]>(resolve => answers.set(asked, resolve))),
        );
        TestBed.tick();
        expect(preview.statements()).toBeUndefined();
        answers.get('a')?.(['drop a']);
        await Promise.resolve();
        expect(preview.ready()).toBe('a');

        change.set('b');
        TestBed.tick();
        expect(preview.ready()).toBeUndefined();
        change.set('c');
        TestBed.tick();
        answers.get('c')?.(['drop c']);
        answers.get('b')?.(['drop b']);
        await Promise.resolve();
        expect(preview.statements()).toEqual(['drop c']);
        expect(preview.ready()).toBe('c');
    });
});
