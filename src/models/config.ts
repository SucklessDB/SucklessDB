import { type Node, type ParseError, parseTree, printParseErrorCode } from 'jsonc-parser';
import {
    ACTIONS,
    type Action,
    conflictOf,
    DEFAULT_KEYS,
    isFixed,
    type Keymap,
    parseKeys,
    SHORTCUTS,
    writeKeys,
} from './shortcuts';

/** What the user decides in `settings.json`. What the app only remembers, such as widths, is not here. */
export interface Config {
    rowHeight: 'compact' | 'normal' | 'roomy';
    pageSize: number;
    nullText: string;
    vimKeys: boolean;
    confirmProduction: boolean;
    keys: Keymap;
}

export interface Problem {
    message: string;
    offset: number;
    /** 1-based. */
    line: number;
}

export type ParsedConfig = { config: Config; problem?: undefined } | { config?: undefined; problem: Problem };

export const DEFAULT_CONFIG: Config = {
    rowHeight: 'normal',
    pageSize: 200,
    nullText: 'NULL',
    vimKeys: true,
    confirmProduction: true,
    keys: DEFAULT_KEYS,
};

type Option = Exclude<keyof Config, 'keys'>;

const OPTIONS: Record<Option, { about: string; isValid: (value: unknown) => boolean; expected: string }> = {
    rowHeight: {
        about: 'Height of rows in tables: "compact", "normal" or "roomy".',
        isValid: value => ['compact', 'normal', 'roomy'].includes(value as string),
        expected: '"compact", "normal" or "roomy"',
    },
    pageSize: {
        about: 'Rows read at a time. More are read while scrolling.',
        isValid: value => Number.isInteger(value) && Number(value) >= 10 && Number(value) <= 10_000,
        expected: 'a number from 10 to 10000',
    },
    nullText: {
        about: 'What is shown in place of a missing value.',
        isValid: value => typeof value === 'string',
        expected: 'a text in quotes',
    },
    vimKeys: {
        about: 'Move with H J K L like in Vim. Arrow keys always work.',
        isValid: value => typeof value === 'boolean',
        expected: 'true or false',
    },
    confirmProduction: {
        about: 'Type the name of the database before writing to production.',
        isValid: value => typeof value === 'boolean',
        expected: 'true or false',
    },
};

const SYNTAX: Record<string, string> = {
    CommaExpected: 'A comma is missing before this',
    ColonExpected: 'A colon is missing before this',
    ValueExpected: 'A value is missing',
    PropertyNameExpected: 'A name in quotes is missing',
    CloseBraceExpected: 'A closing } is missing',
    CloseBracketExpected: 'A closing ] is missing',
    UnexpectedEndOfString: 'A closing quote is missing',
    UnexpectedEndOfComment: 'The comment does not end',
};

/** JSON with comments. All of it is used or, when something is wrong, none. */
export function parseConfig(text: string): ParsedConfig {
    const fail = (offset: number, message: string): ParsedConfig => ({
        problem: { message, offset, line: text.slice(0, offset).split('\n').length },
    });
    const errors: ParseError[] = [];
    const root = parseTree(text, errors, { allowTrailingComma: true, allowEmptyContent: true });
    if (errors.length)
        return fail(errors[0].offset, SYNTAX[printParseErrorCode(errors[0].error)] ?? 'This is not valid JSON');
    if (root && root.type !== 'object') return fail(root.offset, 'Settings have to be in { }');

    const config = { ...DEFAULT_CONFIG };
    let custom: Node | undefined;
    for (const [name, value, node] of entries(root)) {
        if (name === 'keys') {
            if (value.type !== 'object') return fail(value.offset, 'Shortcuts have to be in { }');
            custom = value;
            continue;
        }
        if (!Object.hasOwn(OPTIONS, name)) return fail(node.offset, `There is no setting called "${name}"`);
        const option = OPTIONS[name as Option];
        if (!option.isValid(value.value)) return fail(value.offset, `${name} has to be ${option.expected}`);
        Object.assign(config, { [name]: value.value });
    }

    const keymap = { ...DEFAULT_KEYS };
    const changed: { action: Action; keys: string; node: Node }[] = [];
    for (const [name, value, node] of entries(custom)) {
        if (!Object.hasOwn(SHORTCUTS, name)) return fail(node.offset, `There is no action called "${name}"`);
        const action = name as Action;
        const written = value.type === 'null' ? [] : value.type === 'array' ? (value.children ?? []) : [value];
        const all: string[] = [];
        for (const item of written) {
            const keys = typeof item.value === 'string' ? parseKeys(item.value) : undefined;
            if (!keys) return fail(item.offset, 'This is not a shortcut. Write it like "cmd+shift+t"');
            if (isFixed(keys, config.vimKeys)) return fail(item.offset, `"${item.value}" is taken and cannot be used`);
            all.push(keys);
            changed.push({ action, keys, node: item });
        }
        keymap[action] = all;
    }
    for (const { action, keys, node } of changed) {
        const other = conflictOf(action, keys, keymap);
        if (other) return fail(node.offset, `"${node.value}" already belongs to ${other}`);
    }
    return { config: { ...config, keys: keymap } };
}

/** A new file: every setting with what it does, and every shortcut ready to be changed. */
export function configTemplate(config: Config, isMac: boolean): string {
    const options = (Object.keys(OPTIONS) as Option[]).flatMap(name => [
        `    // ${OPTIONS[name].about}`,
        `    "${name}": ${JSON.stringify(config[name])},`,
        '',
    ]);
    const keys = ACTIONS.map(action => {
        const written = SHORTCUTS[action].keys.map(key => JSON.stringify(writeKeys(key, isMac)));
        return `        // "${action}": ${written.length > 1 ? `[${written.join(', ')}]` : written[0]},`;
    });
    return [
        '// What is missing here uses its default.',
        '{',
        ...options,
        `    // Shortcuts. Remove the slashes in front of a line (${isMac ? 'Cmd' : 'Ctrl'}+/) and write other keys.`,
        '    // Those without cmd or ctrl do not work while writing. null turns a shortcut off.',
        '    "keys": {',
        ...keys,
        '    }',
        '}',
        '',
    ].join('\n');
}

function entries(object: Node | undefined): [name: string, value: Node, name: Node][] {
    return (object?.children ?? []).flatMap(({ children }) =>
        children?.length === 2 ? [[children[0].value, children[1], children[0]]] : [],
    );
}
