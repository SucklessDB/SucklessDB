/** Tells what a statement does from its first words. */

// Without `begin` and `start`: nothing can make an open transaction read-only, so opening one is confirmed.
const READS = /^(select|show|explain|describe|desc|values|table|set|use|with|commit|rollback)\b/i;
/** Settings of the whole MySQL server and of its accounts. Others end with the session. */
const SETS_SERVER = /^set\b[\s\S]*\b(global|persist|persist_only|password|default\s+role)\b/i;
/** What can call a function. */
const CALLS = /^(select|with|explain|values|table)\b/i;
/** Where a statement that starts by reading can still hide a write. */
const MAY_WRITE = /^(select|with|explain)\b/i;
const WRITES = /\b(insert|update|delete|merge|create|alter|drop|truncate|replace|into)\b/i;
const LOCKS = /\bfor\s+(no\s+key\s+)?update\b/gi;
// MySQL runs what is inside of `/*! … */`, so that is not skipped.
const LEADING_COMMENTS = /^(?:\s|\(|--.*|#.*|\/\*(?!!)[\s\S]*?\*\/)+/;

/**
 * Anything not known to only read counts as writing. So does `select 'delete'`:
 * a needless question is better than a write to production without one.
 */
export function writes(sql: string): boolean {
    const bare = withoutLeadingComments(sql);
    if (!bare) return false;
    if (!READS.test(bare) || SETS_SERVER.test(bare)) return true;
    return MAY_WRITE.test(bare) && WRITES.test(bare.replace(LOCKS, ''));
}

/** Reads by the look of it, but a function it calls could write. */
export function mayHideWrite(sql: string): boolean {
    return !writes(sql) && CALLS.test(withoutLeadingComments(sql));
}

export function changesStructure(sql: string): boolean {
    return /^(create|alter|drop|rename|truncate|comment)\b/i.test(withoutLeadingComments(sql));
}

/** One line for a label. */
export function summary(sql: string): string {
    return sql
        .replace(/--.*|\/\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function withoutLeadingComments(sql: string): string {
    return sql.replace(LEADING_COMMENTS, '');
}
