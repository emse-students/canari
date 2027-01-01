// Counts the history SEALS in a log, by cause (`[HISTORY_WITHHELD] ... sealed`, ERROR level).
//
// WHY (owner, 2026-11-19): a seal of a conversation's history is lifted ONLY once seals are counted
// and honest users are shown to reach them (docs/wiki/decisions/owner-decisions-of-2026-11-19.md).
// A seal is for good, so the count by cause is what says whether an honest device reaches one.
//
// WHERE THE LINES ARE. They are written by the CLIENT (`historyWithheld.ts`, `deviceNotices`), so a
// server log holds one only when a client line reaches it; a device's own log does (the harness's
// `bun logs.mjs --device <id> --raw`, a phone's logcat). This reads any log text, on stdin or from
// the files named, and the weekly `seal-count` job of `scheduled.yml` feeds it the estate's
// container logs.
//
//   bun tools/seal-count/count.mjs < some.log
//   bun tools/seal-count/count.mjs a.log b.log
//
// Output: one line per cause with its count and how many distinct conversations (8-character ids)
// it sealed, then a total. No conversation is named beyond its 8 characters, as the lines do.

import { readFileSync } from 'node:fs';

/** The causes a seal line names, in the order they are tried. The last one catches a new wording. */
export const CAUSES = [
  {
    cause: 'device-events-dropped',
    // `sealUnlessKeyGroup(..., 'device events were dropped')`: the native device-event queue
    // (512) overflowed while the app stayed closed, or a sign-out or account switch cut the list.
    test: (why) => /device events were dropped/.test(why),
  },
  {
    cause: 'device-event-undecided',
    test: (why) => /a device event could not be decided/.test(why),
  },
  {
    cause: 'too-many-withheld',
    test: (why) => /more than \d+ devices withheld/.test(why),
  },
  {
    cause: 'too-many-departed',
    test: (why) => /more than \d+ withheld devices left/.test(why),
  },
];

/** Matches both shapes: `<id>... sealed - <why>; no history...` and `... in <id>... - the conversation is sealed`. */
const SEALED_WHY = /\[HISTORY_WITHHELD\] ([0-9a-f]{4,}|[\w-]{4,})\.\.\. sealed - (.*?); no history is answered/;
const SEALED_SIZE = [
  /\[HISTORY_WITHHELD\] (more than \d+ devices withheld) in ([\w-]{4,})\.\.\. - the conversation is sealed/,
  /\[HISTORY_WITHHELD\] (more than \d+ withheld devices left) ([\w-]{4,})\.\.\. - the conversation is sealed/,
];

/**
 * Reads the seal a log line records, or `null` for any other line.
 * @param {string} line
 * @returns {{ conversation: string, cause: string } | null}
 */
export function parseSeal(line) {
  for (const pattern of SEALED_SIZE) {
    const sized = pattern.exec(line);
    if (sized) return { conversation: sized[2], cause: causeOf(sized[1]) };
  }
  const why = SEALED_WHY.exec(line);
  if (why) return { conversation: why[1], cause: causeOf(why[2]) };
  return null;
}

/** The named cause of a `why` text; `other` for a wording this list does not know. */
export function causeOf(why) {
  return CAUSES.find((c) => c.test(why))?.cause ?? 'other';
}

/**
 * Counts every seal line of `text` by cause.
 * @param {string} text
 * @returns {{ total: number, byCause: Map<string, { count: number, conversations: Set<string> }> }}
 */
export function countSeals(text) {
  const byCause = new Map();
  let total = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('[HISTORY_WITHHELD]') || !line.includes('sealed')) continue;
    const seal = parseSeal(line);
    if (!seal) continue;
    total += 1;
    const entry = byCause.get(seal.cause) ?? { count: 0, conversations: new Set() };
    entry.count += 1;
    entry.conversations.add(seal.conversation);
    byCause.set(seal.cause, entry);
  }
  return { total, byCause };
}

/** The report, one line per cause, sorted by count then name. */
export function formatReport({ total, byCause }) {
  const rows = [...byCause.entries()].sort(
    (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])
  );
  const lines = rows.map(
    ([cause, e]) => `seal-count: ${cause} - ${e.count} line(s), ${e.conversations.size} conversation(s)`
  );
  lines.push(`seal-count: total ${total} seal line(s)`);
  return lines.join('\n');
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  console.error(`[seal-count] reading ${files.length === 0 ? 'stdin' : `${files.length} file(s)`}`);
  const text =
    files.length === 0
      ? readFileSync(0, 'utf8')
      : files.map((f) => readFileSync(f, 'utf8')).join('\n');
  console.log(formatReport(countSeals(text)));
}
