import { configTemplate, DEFAULT_CONFIG, parseConfig } from './config';
import { ACTIONS, conflictOf, DEFAULT_KEYS, isFixed, parseKeys, writeKeys } from './shortcuts';

const problem = (text: string) => parseConfig(text).problem;

describe('settings file', () => {
    it('starts with everything in it and nothing changed', () => {
        const config = { ...DEFAULT_CONFIG, nullText: '-', vimKeys: false };
        expect(parseConfig(configTemplate(config, true))).toEqual({ config });
        expect(parseConfig('')).toEqual({ config: DEFAULT_CONFIG });
    });

    it('works with all shortcuts uncommented', () => {
        const text = configTemplate(DEFAULT_CONFIG, true).replace(/\/\/ (".*],|".*",)$/gm, '$1');
        expect(text).toContain('\n        "newQuery": ["q", "cmd+t"],');
        expect(parseConfig(text)).toEqual({ config: DEFAULT_CONFIG });
    });

    it('changes shortcuts, also to several or none', () => {
        const { config } = parseConfig('{"keys": {"newQuery": "Cmd+Shift+N", "undo": null, "copy": ["c+x"]}}');
        expect(config).toBeUndefined();
        const keys = parseConfig('{"keys": {"newQuery": ["w", "Cmd+Shift+N"], "undo": null}}').config?.keys;
        expect(keys).toEqual({ ...DEFAULT_KEYS, newQuery: ['w', 'mod+shift+n'], undo: [] });
    });

    it('says what is wrong and on which line', () => {
        expect(problem('{\n"vimKeys": true\n"pageSize": 100}')).toEqual({
            message: 'A comma is missing before this',
            offset: 18,
            line: 3,
        });
        expect(problem('{"rowHeigth": "roomy"}')?.message).toBe('There is no setting called "rowHeigth"');
        expect(problem('{"pageSize": "many"}')?.message).toBe('pageSize has to be a number from 10 to 10000');
        expect(problem('{"keys": {"fly": "w"}}')?.message).toBe('There is no action called "fly"');
        expect(problem('{"keys": {"undo": "cmd+q"}}')?.message).toBe('"cmd+q" is taken and cannot be used');
        expect(problem('{"keys": {"undo": "Ctrl+W"}}')?.message).toBe('"Ctrl+W" already belongs to closeTab');
    });

    it('lets two actions swap their keys', () => {
        expect(problem('{"keys": {"undo": "x", "closeTab": "u"}}')).toBeUndefined();
    });

    it('frees H J K L without the Vim movement', () => {
        expect(problem('{"keys": {"undo": "j"}}')).toBeDefined();
        expect(problem('{"vimKeys": false, "keys": {"undo": "j"}}')).toBeUndefined();
    });
});

describe('shortcuts', () => {
    it('do not collide by default', () => {
        for (const action of ACTIONS) {
            for (const keys of DEFAULT_KEYS[action]) {
                expect(conflictOf(action, keys, DEFAULT_KEYS))
                    .withContext(`${action} ${keys}`)
                    .toBeUndefined();
                expect(isFixed(keys, true)).withContext(keys).toBeFalse();
                expect(parseKeys(writeKeys(keys, true))).toBe(keys);
                expect(parseKeys(writeKeys(keys, false))).toBe(keys);
            }
        }
    });
});
