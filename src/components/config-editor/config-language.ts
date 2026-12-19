import { StreamLanguage } from '@codemirror/language';

/** Colours of JSON with comments. What is wrong in it is up to the parser of settings. */
export const CONFIG_LANGUAGE = StreamLanguage.define({
    name: 'settings',
    languageData: { commentTokens: { line: '//' }, closeBrackets: { brackets: ['[', '{', '"'] } },
    token(stream) {
        if (stream.eatSpace()) return null;
        if (stream.match(/^\/\/.*/)) return 'comment';
        if (stream.match(/^"(\\.|[^"\\])*"?/)) return stream.match(/^\s*:/, false) ? 'keyword' : 'string';
        if (stream.match(/^-?\d[\d.eE+-]*/)) return 'number';
        if (stream.match(/^(true|false|null)\b/)) return 'bool';
        stream.next();
        return null;
    },
});
