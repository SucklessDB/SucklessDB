import { Pipe, type PipeTransform } from '@angular/core';

/** Milliseconds as `3.1 ms` or `2.40 s`. */
@Pipe({ name: 'duration' })
export class DurationPipe implements PipeTransform {
    public transform(ms: number): string {
        if (ms < 0.1) return '<0.1 ms';
        if (ms < 10) return `${ms.toFixed(1)} ms`;
        return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
    }
}
