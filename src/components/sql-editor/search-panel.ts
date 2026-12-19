import {
    closeSearchPanel,
    findNext,
    findPrevious,
    getSearchQuery,
    openSearchPanel,
    SearchQuery,
    search,
    selectNextOccurrence,
    setSearchQuery,
} from '@codemirror/search';
import type { Extension } from '@codemirror/state';
import { type EditorView, keymap, type Panel, runScopeHandlers } from '@codemirror/view';

const SCOPE = 'editor search-panel';

/** A single field over the text. Enter goes to the next match, Shift+Enter to the previous one. */
function createPanel(view: EditorView): Panel {
    const field = document.createElement('input');
    field.className = 'input input-sm w-full font-mono text-[13px]';
    field.placeholder = 'Find';
    field.spellcheck = false;
    field.autocomplete = 'off';
    field.setAttribute('aria-label', 'Find');
    // The editor looks for this when it opens the panel again.
    field.setAttribute('main-field', 'true');
    field.value = getSearchQuery(view.state).search;
    field.addEventListener('input', () => {
        view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: field.value, literal: true })) });
    });
    const dom = document.createElement('div');
    dom.className = 'p-2';
    dom.append(field);
    dom.addEventListener('keydown', event => {
        if (runScopeHandlers(view, event, 'search-panel')) event.preventDefault();
        else if (event.key === 'Enter') {
            event.preventDefault();
            (event.shiftKey ? findPrevious : findNext)(view);
        }
    });
    return {
        dom,
        top: true,
        mount: () => field.select(),
        update(update) {
            for (const effect of update.transactions.flatMap(t => t.effects)) {
                if (effect.is(setSearchQuery) && effect.value.search !== field.value) field.value = effect.value.search;
            }
        },
    };
}

export const SEARCH: Extension = [
    search({ top: true, literal: true, createPanel }),
    keymap.of([
        { key: 'Mod-f', run: openSearchPanel, scope: SCOPE },
        { key: 'Mod-g', run: findNext, shift: findPrevious, scope: SCOPE, preventDefault: true },
        { key: 'Escape', run: closeSearchPanel, scope: SCOPE },
        { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
    ]),
];
