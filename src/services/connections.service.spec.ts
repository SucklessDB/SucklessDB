import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConnectionsService } from './connections.service';
import { WorkspaceService } from './workspace.service';

it('selects the connection the user comes back from, every time', () => {
    const visit = signal<{ connection: string } | undefined>(undefined);
    TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection(), { provide: WorkspaceService, useValue: { visit } }],
    });
    const { selectedId } = TestBed.inject(ConnectionsService);
    expect(selectedId()).toBeUndefined();
    visit.set({ connection: 'a' });
    expect(selectedId()).toBe('a');
    selectedId.set('b');
    expect(selectedId()).toBe('b');
    visit.set({ connection: 'a' });
    expect(selectedId()).toBe('a');
});
