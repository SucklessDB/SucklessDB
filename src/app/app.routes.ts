import { inject } from '@angular/core';
import { Router, type Routes } from '@angular/router';
import { ConnectionsComponent } from '@/routes/connections/connections.component';
import { WorkspaceService } from '@/services/workspace.service';

const connected = () => !!inject(WorkspaceService).session() || inject(Router).parseUrl('/connections');

export const routes: Routes = [
    { path: 'connections', component: ConnectionsComponent },
    {
        path: 'database',
        canActivate: [connected],
        loadComponent: () => import('@/routes/database/database.component').then(m => m.DatabaseComponent),
    },
    {
        path: 'settings',
        loadComponent: () => import('@/routes/settings/settings.component').then(m => m.SettingsComponent),
    },
    {
        path: 'shortcuts',
        loadComponent: () => import('@/routes/shortcuts/shortcuts.component').then(m => m.ShortcutsComponent),
    },
    { path: '**', redirectTo: 'connections', pathMatch: 'full' },
];
