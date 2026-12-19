import { Pipe, type PipeTransform } from '@angular/core';
import { showKeys } from '@/services/command.service';

/** `mod+k` as `⌘K`. */
@Pipe({ name: 'keys' })
export class KeysPipe implements PipeTransform {
    public transform = showKeys;
}
