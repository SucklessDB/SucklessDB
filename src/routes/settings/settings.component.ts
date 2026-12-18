import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PageComponent } from '@/components/page/page.component';
import { type Settings, SettingsService } from '@/services/settings.service';
import { type Segment, SegmentedComponent } from '@/ui-utils/segmented/segmented.component';

@Component({
    selector: 'sdb-settings',
    templateUrl: './settings.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [FormsModule, PageComponent, SegmentedComponent],
})
export class SettingsComponent {
    protected readonly settings = inject(SettingsService);

    protected readonly rowHeights: Segment<Settings['rowHeight']>[] = [
        { value: 'compact', label: 'Compact' },
        { value: 'normal', label: 'Normal' },
        { value: 'roomy', label: 'Roomy' },
    ];
    protected readonly pageSizes: Segment<string>[] = [100, 200, 500, 1000].map(n => ({
        value: String(n),
        label: String(n),
    }));

    protected setPageSize(value: string) {
        this.settings.update({ pageSize: Number(value) });
    }
}
