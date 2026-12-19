import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { IS_MAC } from './command.service';

/**
 * On macOS the window has no title bar, so its buttons lie over the top left corner of the page.
 * The `buttons:` variant in the styles makes room for them. They are gone in full screen.
 */
export function makeRoomForWindowButtons() {
    if (!IS_MAC || !isTauri()) return;
    const { classList } = document.documentElement;
    const window = getCurrentWindow();
    const update = async () => classList.toggle('window-buttons', !(await window.isFullscreen()));
    classList.add('window-buttons');
    update();
    window.onResized(update);
}
