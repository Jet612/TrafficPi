/** A form's fields against what was sent and what is stored: what to keep when an answer comes back. */

/** Two values of a field are the same: lists and records by what they hold. */
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

const fieldsOf = <T extends object>(record: T): (keyof T)[] => Object.keys(record) as (keyof T)[];

/** The edits that are left once `sent` has been saved: a field whose value has changed since is still an edit. */
export function editsLeft<T extends object>(edits: Partial<T>, sent: Partial<T>): Partial<T> {
  const left: Partial<T> = {};
  for (const key of fieldsOf(edits)) {
    if (!(key in sent) || !same(edits[key], sent[key])) left[key] = edits[key];
  }
  return left;
}

/** A whole form once `sent` has been saved as `stored`: what has been changed since stays, the rest is what is stored. */
export function afterSave<T extends object>(draft: T, sent: T, stored: T): T {
  const next = { ...draft };
  for (const key of fieldsOf(stored)) {
    if (same(draft[key], sent[key])) next[key] = stored[key];
  }
  return next;
}

/** What to send for a record that somebody else may have changed: what is stored now, with only what was changed here (`mine` against `base`). */
export function withChanges<T extends object>(fresh: T, base: T, mine: T): T {
  const next = { ...fresh };
  for (const key of fieldsOf(mine)) {
    if (!same(mine[key], base[key])) next[key] = mine[key];
  }
  return next;
}
