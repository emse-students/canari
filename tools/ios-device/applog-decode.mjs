/**
 * Pure decoding of the iPhone in-app log, split from `applog.mjs` (which needs a device) so it is
 * testable. A Records value is a structured clone of `{chars, text, session, firstSeq, ...}`: the
 * text is stored as 16-bit units when it holds a non-Latin1 character, 8-bit otherwise, with
 * binary fields around it. Decoding is heuristic and has TWO artefacts, both of which hid log lines
 * that WERE stored (reading of 1.11.0-alpha.4, 2026-12-16: the fold stored a one-line chunk and the
 * pull showed nothing, and the first line of a 401..476 chunk was missing):
 *  - the clone's header bytes sit in front of the FIRST line of a chunk, so a stamp-anchored test
 *    dropped that line (a one-line chunk vanished entirely);
 *  - the next field's key bytes sit after the LAST line, read as CJK-like characters, so the line
 *    never equalled the same line of the native spill and was merged in twice.
 */

const STAMP = /\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} [LIWE] /;
const STAMP_G = new RegExp(STAMP.source, 'g');
/**
 * The first character that cannot be log text: the next field's key bytes read as 16-bit units.
 * ACCEPTED LOSS: a log line that really holds CJK, Kana, Hangul or fullwidth text is cut at that
 * character too; the app's lines are English with French user text, and this is a workstation
 * reading tool, never the stored log. The spill path applies the same cut on purpose, so a ring
 * line and its spill copy stay equal and are never merged twice.
 */
/** Code-unit ranges, inclusive, that log text never holds (a char-code test, not a regex: lint forbids control characters in one). */
const JUNK_RANGES = [
  [0x0000, 0x0008],
  [0x1000, 0x1fff],
  [0x2e80, 0xd7ff],
  [0xe000, 0xfffd],
];
const isJunk = (c) => JUNK_RANGES.some(([lo, hi]) => c >= lo && c <= hi);
/** The index of the first junk code unit in `s`, or -1. */
function firstJunk(s) {
  for (let i = 0; i < s.length; i++) if (isJunk(s.charCodeAt(i))) return i;
  return -1;
}

const count = (s) => (s.match(STAMP_G) ?? []).length;

/** One decoded line cut to the log line it holds: header bytes before the stamp and key bytes after the text go. */
export function cleanLine(raw) {
  const m = STAMP.exec(raw);
  if (!m) return null;
  const line = raw.slice(m.index);
  const junk = firstJunk(line);
  return junk >= 0 ? line.slice(0, junk) : line;
}

/** The log lines of one Records value (raw bytes), in stored order. */
export function decodeRecordValue(value) {
  const v = Buffer.from(value);
  let best = '';
  for (const p of [0, 1]) {
    const t = v.subarray(p, v.length - ((v.length - p) % 2)).toString('utf16le');
    if (count(t) > count(best)) best = t;
  }
  if (count(best) < 5) {
    const t = v.toString('latin1');
    if (count(t) > count(best)) best = t;
  }
  const lines = [];
  for (const raw of best.split('\n')) {
    const l = cleanLine(raw);
    if (l !== null) lines.push(l);
  }
  return lines;
}

/**
 * Adds the lines of the native spill (JSON records) the ring does not hold, by exact text (stamp
 * included). Returns the number added; `onBad` is called once per unreadable record.
 */
export function mergeSpill(lines, spillText, onBad = () => {}) {
  const seen = new Set(lines);
  let added = 0;
  for (const rec of spillText.split('\n')) {
    if (!rec) continue;
    try {
      for (const raw of String(JSON.parse(rec).text).split('\n')) {
        const l = cleanLine(raw);
        if (l !== null && !seen.has(l)) {
          seen.add(l);
          lines.push(l);
          added++;
        }
      }
    } catch {
      onBad();
    }
  }
  return added;
}
