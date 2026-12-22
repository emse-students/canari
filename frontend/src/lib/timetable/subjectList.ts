import { subjectKey } from './subjectColor';

/** One subject of the loaded lessons, as the colour list draws it. */
export interface SubjectRow {
  key: string;
  /** A title to show: the shortest one the lessons of this subject carry. */
  label: string;
}

/**
 * The distinct subjects among `titles` (by {@link subjectKey}, so "Cours X" and "TD X" are one row),
 * sorted by key. The label is the shortest title of the subject, which is the one without a
 * session kind's decoration when there is one.
 */
export function subjectRows(titles: Iterable<string>): SubjectRow[] {
  const byKey = new Map<string, string>();
  for (const title of titles) {
    const key = subjectKey(title);
    const held = byKey.get(key);
    if (held === undefined || title.length < held.length) byKey.set(key, title);
  }
  return [...byKey]
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.key.localeCompare(b.key));
}
