/**
 * The personal layer's model: the merge converges whatever the order, an edit made after seeing another
 * always wins, two unseen edits tie-break on the device id (never a clock), a snapshot is read
 * defensively, and the hide filter and the orphan purge act on the EXACT session identity.
 */
import { describe, expect, it } from 'vitest';
import type { LinkRead, TimetableEvent } from './api';
import {
  MAX_LIVE,
  MAX_NOTE,
  MAX_R,
  MAX_SNAPSHOT_CHARS,
  MAX_TOMBSTONES,
  applyLayer,
  beats,
  editLayer,
  emptyLayer,
  encodeSnapshot,
  entriesOf,
  entryKey,
  holdsNewerThan,
  mergeEntries,
  orphanKeys,
  parseSnapshot,
  sessionIdOf,
  sessionIdsOfRead,
  type Layer,
  type LayerEntry,
} from './personalLayer';
import type { CalEvent } from './timetableLogic';

const AT = '2026-12-21T08:00:00.000Z';

function edit(layer: Layer, key: string, value: any, device: string): Layer {
  const out = editLayer(layer, key, value, device);
  if (!out.ok) throw new Error(`edit refused: ${out.reason}`);
  return out.layer;
}

function ev(over: Partial<CalEvent> = {}): CalEvent {
  return {
    key: 'k',
    linkId: 'l1',
    linkName: 'EDT',
    color: '#000',
    uid: 'u1',
    occ: 't1000',
    title: 'Maths',
    allDay: false,
    start: new Date(AT),
    end: new Date('2026-12-21T10:00:00.000Z'),
    room: null,
    description: null,
    teacher: null,
    ...over,
  };
}

describe('session identity', () => {
  it('is the link, the uid and the occurrence, each encoded', () => {
    expect(sessionIdOf('l1', 'u1', 't1000')).toBe('l1|u1|t1000');
    expect(sessionIdOf('l1', 'a|b', '')).toBe('l1|a%7Cb|');
    expect(sessionIdOf('l1', 'u1', 't1000')).not.toBe(sessionIdOf('l1', 'u1', 't2000'));
    expect(sessionIdOf('l1', 'u1', 't1000')).not.toBe(sessionIdOf('l2', 'u1', 't1000'));
  });
  it('is none for a lesson kept by an older build (no occurrence) or an id that is too long', () => {
    expect(sessionIdOf('l1', 'u1', null)).toBeNull();
    expect(sessionIdOf('l1', 'u'.repeat(500), '')).toBeNull();
  });
});

describe('the merge', () => {
  it('lets a higher counter win, and on a tie the greater device id, never a clock', () => {
    const e = (r: number, d: string, v: any = null): LayerEntry => ({ k: 'h:a', r, d, v });
    expect(beats(e(2, 'a'), e(1, 'z'))).toBe(true);
    expect(beats(e(1, 'z'), e(2, 'a'))).toBe(false);
    expect(beats(e(3, 'b'), e(3, 'a'))).toBe(true);
    expect(beats(e(3, 'a'), e(3, 'a'))).toBe(false);
  });

  it('stamps an edit above what the device had seen, so a later edit beats an earlier one', () => {
    const key = entryKey('n', 's');
    const a1 = edit(emptyLayer(), key, { at: AT, t: 'one' }, 'devA');
    // B receives A's entry, then edits it: it starts from r=1, so it is r=2 and wins over A's r=1.
    const b = edit(
      mergeEntries(emptyLayer(), entriesOf(a1)).layer,
      key,
      { at: AT, t: 'two' },
      'devB'
    );
    const merged = mergeEntries(a1, entriesOf(b)).layer;
    expect((merged.get(key)!.v as any).t).toBe('two');
    // And in the other direction nothing changes.
    expect(mergeEntries(b, entriesOf(a1)).changed).toBe(false);
  });

  it('converges two devices that edited without seeing each other, in either order', () => {
    const key = entryKey('n', 's');
    const a = edit(emptyLayer(), key, { at: AT, t: 'from A' }, 'devA');
    const b = edit(emptyLayer(), key, { at: AT, t: 'from B' }, 'devB');
    const ab = mergeEntries(a, entriesOf(b)).layer;
    const ba = mergeEntries(b, entriesOf(a)).layer;
    expect(entriesOf(ab)).toEqual(entriesOf(ba));
    expect((ab.get(key)!.v as any).t).toBe('from B');
  });

  it('is idempotent and order-free over a set of snapshots (every permutation, repeated)', () => {
    const k1 = entryKey('h', 's1');
    const k2 = entryKey('n', 's1');
    const k3 = entryKey('c', 'maths');
    let a = edit(emptyLayer(), k1, { at: AT }, 'devA');
    a = edit(a, k2, { at: AT, t: 'x' }, 'devA');
    let b = edit(emptyLayer(), k2, { at: AT, t: 'y' }, 'devB');
    b = edit(b, k3, { c: 'subject-2' }, 'devB');
    const c = edit(edit(emptyLayer(), k1, { at: AT }, 'devC'), k1, null, 'devC');
    const sets = [a, b, c].map(entriesOf);
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    const results = perms.map((p) => {
      let layer = emptyLayer();
      for (const i of [...p, ...p]) layer = mergeEntries(layer, sets[i]).layer;
      return JSON.stringify(entriesOf(layer));
    });
    expect(new Set(results).size).toBe(1);
  });

  it('carries a deletion as an entry, so it beats the entry it deletes', () => {
    const key = entryKey('h', 's1');
    const hidden = edit(emptyLayer(), key, { at: AT }, 'devA');
    const shown = edit(hidden, key, null, 'devA');
    expect(shown.get(key)!.v).toBeNull();
    expect(mergeEntries(hidden, entriesOf(shown)).layer.get(key)!.v).toBeNull();
    expect(mergeEntries(shown, entriesOf(hidden)).changed).toBe(false);
  });

  it('settles equal counters and devices on the value, so a differing value cannot stay split', () => {
    const k = entryKey('n', 's');
    const x: LayerEntry = { k, r: 1, d: 'd', v: { at: AT, t: 'aaa' } };
    const y: LayerEntry = { k, r: 1, d: 'd', v: { at: AT, t: 'bbb' } };
    const xy = mergeEntries(mergeEntries(emptyLayer(), [x]).layer, [y]).layer;
    const yx = mergeEntries(mergeEntries(emptyLayer(), [y]).layer, [x]).layer;
    expect(entriesOf(xy)).toEqual(entriesOf(yx));
  });

  it('counts an entry it cannot read as newer on the sender side, so nobody answers a storm', () => {
    const k = entryKey('h', 's1');
    const mine = edit(emptyLayer(), k, { at: AT }, 'devA');
    const parsed = parseSnapshot({
      v: 1,
      e: [{ k, r: Number.MAX_SAFE_INTEGER + 10, d: 'devB', v: { at: AT } }],
    });
    expect(parsed).toMatchObject({ ok: true });
    if (parsed.ok) {
      expect(parsed.entries).toEqual([]);
      expect(holdsNewerThan(mine, parsed.claims)).toBe(false);
    }
    // An entry with a value this build cannot read but a readable counter is a claim too.
    const odd = parseSnapshot({ v: 1, e: [{ k, r: 5, d: 'devB', v: { unknown: true } }] });
    if (odd.ok) expect(holdsNewerThan(mine, odd.claims)).toBe(false);
  });

  it('answers a snapshot only when it holds something the sender lacked or newer', () => {
    const key = entryKey('h', 's1');
    const mine = edit(emptyLayer(), key, { at: AT }, 'devA');
    expect(holdsNewerThan(mine, [])).toBe(true); // a new device announced nothing
    expect(holdsNewerThan(mine, entriesOf(mine))).toBe(false); // the same: no answer, the exchange ends
    expect(holdsNewerThan(emptyLayer(), entriesOf(mine))).toBe(false);
    const newer = edit(mine, key, null, 'devA');
    expect(holdsNewerThan(newer, entriesOf(mine))).toBe(true);
    expect(holdsNewerThan(mine, entriesOf(newer))).toBe(false);
  });
});

describe('bounds', () => {
  it('refuses a live entry past the cap, never truncating, but still accepts a change to one held', () => {
    let layer = emptyLayer();
    for (let i = 0; i < MAX_LIVE; i += 1)
      layer = edit(layer, entryKey('c', `s${i}`), { c: 'a' }, 'd');
    expect(editLayer(layer, entryKey('c', 'one-more'), { c: 'a' }, 'd')).toEqual({
      ok: false,
      reason: 'full',
    });
    expect(editLayer(layer, entryKey('c', 's0'), { c: 'b' }, 'd').ok).toBe(true);
    expect(editLayer(layer, entryKey('c', 's0'), null, 'd').ok).toBe(true);
  });

  it('forgets the oldest tombstones past their bound', () => {
    let layer = emptyLayer();
    for (let i = 0; i < MAX_TOMBSTONES + 20; i += 1) {
      layer = edit(layer, entryKey('c', `s${i}`), { c: 'a' }, 'd');
      layer = edit(layer, entryKey('c', `s${i}`), null, 'd');
    }
    expect([...layer.values()].filter((e) => e.v === null).length).toBe(MAX_TOMBSTONES);
  });

  it('keeps the encoded snapshot inside its ceiling by forgetting the OLDEST sessions first', () => {
    let layer = emptyLayer();
    // More notes than the layer holds, one per day, each as long as allowed: past the count cap.
    for (let i = 0; i < MAX_LIVE + 40; i += 1) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      const month = String(1 + Math.floor(i / 28)).padStart(2, '0');
      const out = editLayer(
        layer,
        entryKey('n', `session-${i}`),
        { at: `2027-${month}-${day}T08:00:00.000Z`, t: 'x'.repeat(MAX_NOTE) },
        'd'
      );
      expect(out.ok).toBe(true);
      if (out.ok) layer = out.layer;
    }
    expect(encodeSnapshot(layer, 'd').length).toBeLessThanOrEqual(MAX_SNAPSHOT_CHARS);
    // The newest session is kept, the earliest was forgotten (as a tombstone).
    expect(layer.get(entryKey('n', `session-${MAX_LIVE + 39}`))!.v).not.toBeNull();
    expect(layer.get(entryKey('n', 'session-0'))!.v).toBeNull();
  });

  it('survives a semester of hides: the oldest leave, the newest stay, size stays within budget', () => {
    let layer = emptyLayer();
    for (let i = 0; i < 400; i += 1) {
      const id = sessionIdOf('l1', `uid-${i}-${'u'.repeat(60)}`, `t${1_700_000_000_000 + i}`)!;
      const at = new Date(Date.UTC(2026, 8, 1) + i * 3_600_000 * 6).toISOString();
      const out = editLayer(layer, entryKey('h', id), { at }, 'd');
      expect(out.ok).toBe(true);
      if (out.ok) layer = out.layer;
      expect(encodeSnapshot(layer, 'd').length).toBeLessThanOrEqual(MAX_SNAPSHOT_CHARS);
    }
    const newest = sessionIdOf('l1', `uid-399-${'u'.repeat(60)}`, `t${1_700_000_000_000 + 399}`)!;
    expect(layer.get(entryKey('h', newest))!.v).not.toBeNull();
  });

  it('never refuses an edit that does not grow the layer, even when it is over its budget', () => {
    // A merged layer over the budget (a peer's entries are taken whole) made of own slots, which are
    // never forgotten to make room: only an edit that does not grow can still go through.
    const big: LayerEntry[] = [];
    for (let i = 0; i < 900; i += 1) {
      big.push({
        k: entryKey('s', `s-${i}`),
        r: 1,
        d: 'peer',
        v: { t: 'z'.repeat(80), s: AT, e: AT, ad: false },
      });
    }
    const over = mergeEntries(emptyLayer(), big).layer;
    expect(encodeSnapshot(over, 'd').length).toBeGreaterThan(MAX_SNAPSHOT_CHARS);
    const del = editLayer(over, entryKey('s', 's-3'), null, 'd');
    expect(del.ok).toBe(true);
    const shorter = editLayer(over, entryKey('s', 's-4'), { t: 'z', s: AT, e: AT, ad: false }, 'd');
    expect(shorter.ok).toBe(true);
    // ...while an edit that GROWS it is refused: nothing is left to forget.
    expect(editLayer(over, entryKey('s', 'new'), { t: 'z', s: AT, e: AT, ad: false }, 'd').ok).toBe(
      false
    );
  });

  it('refuses a counter past its cap, so no value can be pushed beyond what a build reads', () => {
    const maxed = mergeEntries(emptyLayer(), [
      { k: entryKey('h', 's'), r: MAX_R, d: 'p', v: { at: AT } },
    ]).layer;
    expect(editLayer(maxed, entryKey('h', 's'), null, 'd')).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('accepts a session id up to 400 characters, which the edit and the parse both carry', () => {
    const uid = 'e'.repeat(250);
    const id = sessionIdOf('l1', uid, 't1700000000000')!;
    expect(id.length).toBeGreaterThan(122);
    expect(id.length).toBeLessThanOrEqual(400);
    const layer = edit(emptyLayer(), entryKey('h', id), { at: AT }, 'd');
    const parsed = parseSnapshot(JSON.parse(encodeSnapshot(layer, 'd')));
    expect(parsed).toMatchObject({ ok: true, dropped: 0 });
    if (parsed.ok) expect(parsed.entries).toHaveLength(1);
  });

  it('refuses an invalid key or value', () => {
    expect(editLayer(emptyLayer(), 'x:1', { c: 'a' }, 'd')).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(editLayer(emptyLayer(), entryKey('c', 'm'), { c: 'RED;evil' }, 'd').ok).toBe(false);
    expect(editLayer(emptyLayer(), entryKey('n', 's'), { at: AT, t: '  ' }, 'd').ok).toBe(false);
    expect(editLayer(emptyLayer(), entryKey('h', 's'), { at: AT }, '').ok).toBe(false);
  });
});

describe('the snapshot frame', () => {
  it('round-trips, in key order', () => {
    let layer = edit(emptyLayer(), entryKey('n', 'b'), { at: AT, t: 'note' }, 'd');
    layer = edit(layer, entryKey('h', 'a'), { at: AT }, 'd');
    const parsed = parseSnapshot(JSON.parse(encodeSnapshot(layer, 'd')));
    expect(parsed).toMatchObject({ ok: true, dropped: 0 });
    if (parsed.ok) expect(parsed.entries.map((e) => e.k)).toEqual(['h:a', 'n:b']);
  });

  it('refuses another format whole and drops a malformed entry, counted, never guessed', () => {
    expect(parseSnapshot({ v: 2, e: [] })).toEqual({ ok: false, reason: 'format' });
    expect(parseSnapshot(null)).toEqual({ ok: false, reason: 'format' });
    const good: LayerEntry = { k: 'h:a', r: 1, d: 'd', v: { at: AT } };
    const out = parseSnapshot({
      v: 1,
      e: [
        good,
        { k: 'h:b', r: 0, d: 'd', v: { at: AT } }, // r not positive
        { k: 'zz:b', r: 1, d: 'd', v: null }, // unknown kind
        { k: 'n:c', r: 1, d: 'd', v: { at: AT } }, // note without text
        { k: 'h:d', r: 1.5, d: 'd', v: { at: AT } },
        { k: 'h:e', r: 1, d: '', v: null },
      ],
    });
    expect(out).toMatchObject({ ok: true, dropped: 5 });
    if (out.ok) expect(out.entries).toEqual([good]);
  });

  it('clips a note to its length on the way in', () => {
    const out = parseSnapshot({
      v: 1,
      e: [{ k: 'n:a', r: 1, d: 'd', v: { at: AT, t: 'y'.repeat(MAX_NOTE + 50) } }],
    });
    if (out.ok) expect((out.entries[0].v as any).t.length).toBe(MAX_NOTE);
  });
});

describe('the layer over the lessons', () => {
  const s1 = ev({ occ: 't1000' });
  const s2 = ev({ occ: 't2000', start: new Date('2026-12-28T08:00:00.000Z') });
  const other = ev({ uid: 'u2', occ: '' });

  it('hides ONE session of a series, not its siblings nor another event', () => {
    const id = sessionIdOf('l1', 'u1', 't1000')!;
    const layer = edit(emptyLayer(), entryKey('h', id), { at: AT }, 'd');
    const view = applyLayer([s1, s2, other], layer, '#111');
    expect(view.hidden.map((a) => a.event.occ)).toEqual(['t1000']);
    expect(view.shown.map((a) => a.event.occ)).toEqual(['', 't2000']);
  });

  it('hides nothing when the hide names a session that is not there', () => {
    const layer = edit(
      emptyLayer(),
      entryKey('h', sessionIdOf('l1', 'u1', 't9999')!),
      { at: AT },
      'd'
    );
    const view = applyLayer([s1, s2], layer, '#111');
    expect(view.hidden).toEqual([]);
    expect(view.shown).toHaveLength(2);
  });

  it('attaches a note to its session only, and adds own slots', () => {
    let layer = edit(
      emptyLayer(),
      entryKey('n', sessionIdOf('l1', 'u1', 't2000')!),
      { at: AT, t: 'apporter la calculatrice' },
      'd'
    );
    layer = edit(
      layer,
      entryKey('s', 'slot-1'),
      { t: 'Revision', s: '2026-12-22T14:00:00.000Z', e: '2026-12-22T16:00:00.000Z', ad: false },
      'd'
    );
    const view = applyLayer([s1, s2], layer, '#111');
    expect(view.shown.find((a) => a.event.occ === 't1000')!.note).toBeNull();
    expect(view.shown.find((a) => a.event.occ === 't2000')!.note).toBe('apporter la calculatrice');
    const own = view.shown.find((a) => a.event.linkId === 'own')!;
    expect(own.event.title).toBe('Revision');
    expect(own.sessionId).toBeNull();
    // Own slots sort among the lessons by start.
    expect(view.shown.map((a) => a.event.start.getTime())).toEqual(
      view.shown.map((a) => a.event.start.getTime()).sort((x, y) => x - y)
    );
  });
});

describe('the orphan purge', () => {
  const FROM = '2026-10-01T00:00:00.000Z';
  const TO = '2027-06-01T00:00:00.000Z';
  const E = (uid: string, occ = ''): TimetableEvent => ({
    uid,
    occ,
    title: 't',
    start: AT,
    end: AT,
    allDay: false,
    room: null,
    description: null,
    teacher: null,
  });
  const read = (over: Partial<LinkRead> = {}): LinkRead => ({
    linkId: 'l1',
    status: 'ok',
    events: [E('present', 't1')],
    truncated: false,
    skipped: 0,
    unsupported: 0,
    ...over,
  });
  const present = sessionIdOf('l1', 'present', 't1')!;
  const gone = sessionIdOf('l1', 'gone', 't1')!;
  const layerOf = (...ids: string[]): Layer =>
    ids.reduce(
      (l, id) => edit(l, entryKey('n', id), { at: AT, t: 'note' }, 'd'),
      emptyLayer() as Layer
    );
  const purge = (layer: Layer, reads: LinkRead[], known = new Set(['l1'])) =>
    orphanKeys(layer, reads, { from: FROM, to: TO }, sessionIdsOfRead(reads), known);

  it('purges a note of a session the successful read no longer has, and only that one', () => {
    expect(purge(layerOf(present, gone), [read()])).toEqual([entryKey('n', gone)]);
  });

  it('purges nothing after a failed or truncated read', () => {
    expect(purge(layerOf(gone), [read({ status: 'unreachable' })])).toEqual([]);
    expect(purge(layerOf(gone), [read({ truncated: true })])).toEqual([]);
    expect(purge(layerOf(gone), [])).toEqual([]);
  });

  it('purges nothing whose anchor lies outside the window or within its safety margin', () => {
    const early = { at: '2026-10-03T08:00:00.000Z' };
    const out = edit(emptyLayer(), entryKey('h', gone), { at: '2025-01-01T08:00:00.000Z' }, 'd');
    expect(purge(out, [read()])).toEqual([]);
    expect(purge(edit(emptyLayer(), entryKey('h', gone), early, 'd'), [read()])).toEqual([]);
  });

  it("purges the entries of a link that is no longer the account's, read or not", () => {
    const lost = sessionIdOf('l9', 'x', '')!;
    expect(purge(layerOf(lost), [read()])).toEqual([entryKey('n', lost)]);
    // ...but never when the link is known and merely unread.
    expect(purge(layerOf(lost), [read()], new Set(['l1', 'l9']))).toEqual([]);
  });

  it('purges nothing after a read that parsed nothing whole: skipped or unsupported events, or no event at all', () => {
    expect(purge(layerOf(gone), [read({ skipped: 1 })])).toEqual([]);
    expect(purge(layerOf(gone), [read({ unsupported: 2 })])).toEqual([]);
    expect(purge(layerOf(gone), [read({ events: [] })])).toEqual([]);
    // A read without those counts says nothing about what it dropped: never a candidate.
    expect(purge(layerOf(gone), [read({ skipped: undefined, unsupported: undefined })])).toEqual(
      []
    );
  });

  it('never matches by title or time: a session that changed uid is an orphan, not carried over', () => {
    const renamed = read({ events: [E('present-v2', 't1')] });
    expect(purge(layerOf(present), [renamed])).toEqual([entryKey('n', present)]);
  });
});
