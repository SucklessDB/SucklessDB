import type { Command } from '@/services/command.service';

/** Commands that match `text`, best first. Equal ones keep their order. */
export function search(commands: readonly Command[], text: string): Command[] {
    return commands
        .map(command => ({ command, score: score(command, text) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ command }) => command);
}

/** Whole title, its start, the start of a word, anywhere, a keyword, and last the letters in order. */
function score(command: Command, text: string): number {
    const title = command.title.toLowerCase();
    const shorter = title.length / 100;
    const starts = (words: string) => words.split(/[\s_.:/-]+/).some(word => word.startsWith(text));
    if (title === text) return 100;
    if (title.startsWith(text)) return 80 - shorter;
    if (starts(title)) return 60 - shorter;
    if (title.includes(text)) return 45 - shorter;
    if (command.keywords && starts(command.keywords.toLowerCase())) return 35;
    let found = 0;
    for (const letter of title) if (letter === text[found]) found++;
    return found === text.length ? 15 - shorter : 0;
}
