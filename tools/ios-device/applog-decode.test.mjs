import { describe, expect, test } from 'bun:test';
import { cleanLine, decodeRecordValue, mergeSpill } from './applog-decode.mjs';

const L = (ms, text) => `2026-12-16 06:20:${String(ms).padStart(2, '0')}.100 L ${text}`;

/** A Records value the way WebKit stores it: raw header bytes, the text as 16-bit units, the next field's raw key bytes. */
function value(lines) {
  const header = Buffer.from([0x05, 0x63, 0x68, 0x61, 0x72, 0x73, 0x01, 0x02, 0x03]);
  const trailer = Buffer.from('session\u0001\u0002', 'latin1');
  return Buffer.concat([header, Buffer.from(lines.join('\n'), 'utf16le'), trailer]);
}

describe('decodeRecordValue (iPhone applog reader)', () => {
  test('a ONE-LINE chunk is read (the fold stored it, the pull showed nothing)', () => {
    const only = L(2, '[ShareTargets] published (left the app) ← 5 target(s)');
    expect(decodeRecordValue(value([only]))).toEqual([only]);
  });

  test('the FIRST line of a chunk is kept, header bytes before the stamp are dropped', () => {
    const lines = [L(1, '[API] ← 200 GET /x (85ms)'), L(2, '[WS] Paused'), L(3, '[LIFECYCLE] App in background')];
    expect(decodeRecordValue(value(lines))).toEqual(lines);
  });

  test('the key bytes after the LAST line do not stay on it, so it equals the spill line', () => {
    const lines = [L(1, 'a'), L(2, '[MLS] state handed off to the background engines')];
    const ring = decodeRecordValue(value(lines));
    expect(ring[1]).toBe(lines[1]);
    const added = mergeSpill(ring, JSON.stringify({ session: 's', firstSeq: 2, lastSeq: 2, text: lines[1] }));
    expect(added).toBe(0);
  });

  test('the 1.11.0-alpha.4 reading: ring 401..476 in one chunk, spill 401..471 + 472..477 merges ONLY 477', () => {
    const ring = [];
    const chunk = [];
    for (let n = 401; n <= 476; n++) chunk.push(L(n % 60, `[X] line ${n}`));
    ring.push(...decodeRecordValue(value(chunk)));
    expect(ring).toEqual(chunk);
    const spill = [
      { session: 's', firstSeq: 401, lastSeq: 471, text: chunk.slice(0, 71).join('\n') },
      ...chunk.slice(71).map((text, i) => ({ session: 's', firstSeq: 472 + i, lastSeq: 472 + i, text })),
      { session: 's', firstSeq: 477, lastSeq: 477, text: L(2, '[ShareTargets] published (left the app)') },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n');
    expect(mergeSpill(ring, spill)).toBe(1);
    expect(ring.at(-1)).toContain('[ShareTargets]');
  });

  test('cleanLine keeps legitimate non-ASCII (arrows, ellipsis, accents, emoji) and drops a non-log line', () => {
    const t = L(1, '[API] ← 200 … é \u{1F600}');
    expect(cleanLine(t)).toBe(t);
    expect(cleanLine('not a log line')).toBeNull();
  });
});
