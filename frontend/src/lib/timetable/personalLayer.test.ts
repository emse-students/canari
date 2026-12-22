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
  PAST_KEEP_DAYS,
  ageCutoff,
  ageOut,
  liveCount,
  valueOf,
  keysOfLink,
  mergeState,
  pastEdgeOf,
  applyLayer,
  beats,
  editLayer,
  emptyLayer,
  encodeSnapshot,
  entriesOf,
  entryKey,
  holdsNewerThan,
  orphanKeys,
  parseSnapshot,
  sessionIdOf,
  sessionIdsOfRead,
  type Layer,
  type LayerEntry,
} from './personalLayer';
import { LINK_FLOOR, MAX_FLOORS, hashKey, linkFloorKey } from './personalFloors';
import type { CalEvent } from './timetableLogic';

const AT = '2026-12-21T08:00:00.000Z';

/** The floor-free merge of the entry rule: what a snapshot does to a layer with no deletion in play. */
function mergeEntries(local: Layer, incoming: readonly LayerEntry[]) {
  const out = mergeState(local, {}, incoming, {});
  return { layer: out.layer, changed: out.layer !== local };
}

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

  it('never lets a build without the optional fields erase them: a hide with its title beats the same hide without', () => {
    const k = entryKey('h', 's');
    const plain: LayerEntry = { k, r: 2, d: 'devA', v: { at: AT } };
    const titled: LayerEntry = { k, r: 2, d: 'devA', v: { at: AT, t: 'Maths', o: 1 } };
    const ab = mergeEntries(mergeEntries(emptyLayer(), [plain]).layer, [titled]).layer;
    const ba = mergeEntries(mergeEntries(emptyLayer(), [titled]).layer, [plain]).layer;
    expect(entriesOf(ab)).toEqual(entriesOf(ba));
    expect((ab.get(k)!.v as { t?: string }).t).toBe('Maths');
  });

  it('answers by the same tie-break as the merge: a claim with an equal counter but a lesser value is answered', () => {
    const k = entryKey('n', 's');
    const mine = mergeEntries(emptyLayer(), [{ k, r: 1, d: 'd', v: { at: AT, t: 'zzz' } }]).layer;
    const theirs = parseSnapshot({ v: 1, e: [{ k, r: 1, d: 'd', v: { at: AT, t: 'aaa' } }] });
    const same = parseSnapshot({ v: 1, e: [{ k, r: 1, d: 'd', v: { at: AT, t: 'zzz' } }] });
    if (theirs.ok && same.ok) {
      expect(holdsNewerThan(mine, theirs.claims)).toBe(true);
      expect(holdsNewerThan(mine, same.claims)).toBe(false);
    }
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

  it('leaves a tombstone anchored to the deleted session, and never tombstones a colour', () => {
    const id = sessionIdOf('l1', 'u1', 't1')!;
    let layer = edit(emptyLayer(), entryKey('h', id), { at: AT }, 'd');
    layer = edit(layer, entryKey('h', id), null, 'd');
    expect(layer.get(entryKey('h', id))).toMatchObject({ v: null, a: AT });
    let colours = edit(emptyLayer(), entryKey('c', 'maths'), { c: 'subject-2' }, 'd');
    colours = edit(colours, entryKey('c', 'maths'), null, 'd');
    expect(colours.get(entryKey('c', 'maths'))!.v).toEqual({ c: 'auto' });
  });

  it('ages out hides, own slots and their tombstones by the one rule, and keeps notes for ever', () => {
    const past = '2026-01-10T08:00:00.000Z';
    const future = '2026-12-21T08:00:00.000Z';
    let layer = edit(emptyLayer(), entryKey('h', 'old'), { at: past }, 'd');
    layer = edit(layer, entryKey('n', 'old'), { at: past, t: 'x' }, 'd'); // a note past its date stays
    layer = edit(layer, entryKey('h', 'old2'), { at: past }, 'd');
    layer = edit(layer, entryKey('h', 'old2'), null, 'd'); // a tombstone of a past hide
    layer = edit(layer, entryKey('n', 'soon'), { at: future, t: 'exam topics' }, 'd');
    layer = edit(layer, entryKey('c', 'maths'), { c: 'subject-2' }, 'd');
    const now = Date.parse('2026-12-19T10:00:00.000Z');
    const out = ageOut(layer, ageCutoff(now));
    expect(out.dropped.map((e) => e.k).sort()).toEqual([
      entryKey('h', 'old'),
      entryKey('h', 'old2'),
    ]);
    expect([...out.layer.keys()].sort()).toEqual([
      entryKey('c', 'maths'),
      entryKey('n', 'old'),
      entryKey('n', 'soon'),
    ]);
    // The cut-off is the past edge of what the Calendrier reads.
    expect(ageCutoff(now)).toBe(Date.UTC(2026, 11, 19) - PAST_KEEP_DAYS * 86_400_000);
  });

  it('drops an old entry a stale peer brings back, by the same rule, at the next pass', () => {
    const past = '2026-01-10T08:00:00.000Z';
    const stale: LayerEntry = { k: entryKey('h', 'old'), r: 1, d: 'peer', v: { at: past } };
    const merged = mergeEntries(emptyLayer(), [stale]).layer;
    expect(merged.size).toBe(1);
    const again = ageOut(merged, ageCutoff(Date.parse('2026-12-19T10:00:00.000Z')));
    expect(again.layer.size).toBe(0);
    expect(again.dropped).toHaveLength(1);
  });

  it('refuses a growing edit past the live cap, deleting nothing', () => {
    let layer = emptyLayer();
    for (let i = 0; i < MAX_LIVE; i += 1)
      layer = edit(layer, entryKey('h', `s${i}`), { at: AT }, 'd');
    const before = entriesOf(layer);
    expect(editLayer(layer, entryKey('h', 'one-more'), { at: AT }, 'd')).toEqual({
      ok: false,
      reason: 'full',
    });
    expect(entriesOf(layer)).toEqual(before);
  });

  it('refuses a growing edit past the size budget, and a FUTURE note is never forgotten to make room', () => {
    let layer = emptyLayer();
    let refused: unknown = null;
    for (let i = 0; i < MAX_LIVE; i += 1) {
      const out = editLayer(
        layer,
        entryKey('n', `session-${i}`),
        { at: '2026-12-21T08:00:00.000Z', t: 'x'.repeat(MAX_NOTE) },
        'd'
      );
      if (!out.ok) {
        refused = out.reason;
        break;
      }
      layer = out.layer;
    }
    expect(refused).toBe('too_large');
    expect(encodeSnapshot(layer, 'd').length).toBeLessThanOrEqual(MAX_SNAPSHOT_CHARS);
    // Every note that was kept is still there, live: nothing was evicted on the way.
    expect(liveCount(layer)).toBe(layer.size);
    expect(layer.get(entryKey('n', 'session-0'))!.v).not.toBeNull();
  });

  it('keeps a semester of hides: the past ages out, the live ones stay under the cap', () => {
    // 150 sessions a day apart, hidden one by one: the first ones turn past, none is evicted.
    const start = Date.UTC(2026, 8, 1);
    let layer = emptyLayer();
    const now = Date.UTC(2026, 11, 19);
    for (let i = 0; i < 150; i += 1) {
      const id = sessionIdOf('l1', `uid-${i}-${'u'.repeat(60)}`, `t${1_700_000_000_000 + i}`)!;
      const at = new Date(start + i * 86_400_000).toISOString();
      const aged = ageOut(layer, ageCutoff(now)).layer;
      const out = editLayer(aged, entryKey('h', id), { at }, 'd');
      expect(out.ok).toBe(true);
      if (out.ok) layer = out.layer;
    }
    layer = ageOut(layer, ageCutoff(now)).layer;
    expect(layer.size).toBeLessThan(150);
    expect(
      [...layer.values()].every(
        (e) => Date.parse(e.v ? (e.v as { at: string }).at : e.a!) >= ageCutoff(now)
      )
    ).toBe(true);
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
      (l, id) => edit(l, entryKey('n', id), { at: AT, t: 'note', o: OCC }, 'd'),
      emptyLayer() as Layer
    );
  const OCC = 1;
  const purge = (layer: Layer, reads: LinkRead[], known = new Set(['l1'])) =>
    orphanKeys(layer, reads, { from: FROM, to: TO }, sessionIdsOfRead(reads), known, OCC);

  it('purges a note of a session the successful read no longer has, and only that one', () => {
    expect(purge(layerOf(present, gone), [read()])).toEqual([entryKey('n', gone)]);
  });

  it('purges nothing after a failed or truncated read', () => {
    expect(purge(layerOf(gone), [read({ status: 'unreachable' })])).toEqual([]);
    expect(purge(layerOf(gone), [read({ truncated: true })])).toEqual([]);
    expect(purge(layerOf(gone), [])).toEqual([]);
  });

  it('purges nothing whose anchor lies outside the window or within its safety margin', () => {
    const early = { at: '2026-10-03T08:00:00.000Z', o: OCC };
    const out = edit(
      emptyLayer(),
      entryKey('h', gone),
      { at: '2025-01-01T08:00:00.000Z', o: OCC },
      'd'
    );
    expect(purge(out, [read()])).toEqual([]);
    expect(purge(edit(emptyLayer(), entryKey('h', gone), early, 'd'), [read()])).toEqual([]);
  });

  it("never makes an entry of a link that is no longer the account's a candidate: its notes go only when the member removes the link", () => {
    const lost = sessionIdOf('l9', 'x', '')!;
    expect(purge(layerOf(lost), [read()])).toEqual([]);
    expect(keysOfLink(layerOf(lost), 'l9')).toEqual([entryKey('n', lost)]);
    expect(keysOfLink(layerOf(lost), 'l1')).toEqual([]);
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

  it('never purges on a read an entry written under another occurrence derivation (or none)', () => {
    const other = edit(emptyLayer(), entryKey('n', gone), { at: AT, t: 'n', o: 0 }, 'd');
    const none = edit(emptyLayer(), entryKey('n', gone), { at: AT, t: 'n' }, 'd');
    expect(purge(other, [read()])).toEqual([]);
    expect(purge(none, [read()])).toEqual([]);
  });

  it('never matches by title or time: a session that changed uid is an orphan, not carried over', () => {
    const renamed = read({ events: [E('present-v2', 't1')] });
    expect(purge(layerOf(present), [renamed])).toEqual([entryKey('n', present)]);
  });
});

describe('edits past the age-out edge, and no-op colours', () => {
  const now = Date.parse('2026-12-19T10:00:00.000Z');
  const edge = ageCutoff(now);
  const day = 86_400_000;
  it('refuses a hide or an own slot before the edge, keeps one at the edge, and never refuses a note', () => {
    const before = new Date(edge - day).toISOString();
    const at = new Date(edge).toISOString();
    expect(editLayer(emptyLayer(), entryKey('h', 'x'), { at: before }, 'd', edge)).toEqual({
      ok: false,
      reason: 'past',
    });
    expect(
      editLayer(
        emptyLayer(),
        entryKey('s', 'x'),
        { t: 't', s: before, e: before, ad: false },
        'd',
        edge
      )
    ).toEqual({ ok: false, reason: 'past' });
    expect(editLayer(emptyLayer(), entryKey('h', 'x'), { at }, 'd', edge).ok).toBe(true);
    expect(
      editLayer(emptyLayer(), entryKey('n', 'x'), { at: before, t: 'kept' }, 'd', edge).ok
    ).toBe(true);
  });

  it('stores nothing for the automatic colour of a subject with no override, or already automatic', () => {
    const empty = emptyLayer();
    const none = editLayer(empty, entryKey('c', 'maths'), null, 'd', edge);
    expect(none.ok && none.layer).toBe(empty);
    const set = edit(empty, entryKey('c', 'maths'), { c: 'subject-2' }, 'd');
    const reset = edit(set, entryKey('c', 'maths'), null, 'd');
    expect(valueOf(reset, entryKey('c', 'maths'))).toEqual({ c: 'auto' });
    const again = editLayer(reset, entryKey('c', 'maths'), null, 'd', edge);
    expect(again.ok && again.layer).toBe(reset);
  });

  it('the read window and the age-out edge are one definition', () => {
    expect(pastEdgeOf(now)).toBe(edge);
  });
});

describe('a deleted note is a floor, never a tombstone', () => {
  const K = entryKey('n', 'a');
  const live = (): Layer => edit(emptyLayer(), K, { at: AT, t: 'x' }, 'me');
  const del = (layer: Layer, floors: Record<string, number> = {}) => {
    const out = editLayer(layer, K, null, 'me', undefined, floors);
    if (!out.ok) throw new Error(out.reason);
    return out;
  };

  it('deleting writes a floor above the deleted counter and leaves nothing in the layer', () => {
    const out = del(live());
    expect(out.layer.has(K)).toBe(false);
    expect(out.floors).toEqual({ [hashKey(K)]: 2 });
    expect(out.entry).toBeNull();
  });

  it('a floor refuses every entry at or below it, whoever sends it and whenever, and not above', () => {
    const floors = del(live()).floors!;
    const stale: LayerEntry = { k: K, r: 1, d: 'other', v: { at: AT, t: 'old' } };
    const equal: LayerEntry = { ...stale, r: 2 };
    const later: LayerEntry = { ...stale, r: 3 };
    expect(mergeState(emptyLayer(), floors, [stale, equal], {}).layer.has(K)).toBe(false);
    expect(mergeState(emptyLayer(), floors, [later], {}).layer.get(K)?.r).toBe(3);
  });

  it('an edit of the key starts above its floor, so a re-created note wins', () => {
    const floors = del(live()).floors!;
    const again = editLayer(emptyLayer(), K, { at: AT, t: 'back' }, 'me', undefined, floors);
    expect(again.ok && again.layer.get(K)?.r).toBe(3);
  });

  it('a floor never refuses a DIFFERENT key', () => {
    const floors = del(live()).floors!;
    const other: LayerEntry = { k: entryKey('n', 'b'), r: 1, d: 'x', v: { at: AT, t: 'keep' } };
    const hide: LayerEntry = { k: entryKey('h', 'a'), r: 1, d: 'x', v: { at: AT } };
    expect(mergeState(emptyLayer(), floors, [other, hide], {}).layer.size).toBe(2);
  });

  it('a note tombstone is not a deletion any more: it is invalid and counted', () => {
    const raw = JSON.stringify({ v: 1, d: 'old', e: [{ k: K, r: 5, d: 'old', v: null }] });
    const parsed = parseSnapshot(JSON.parse(raw));
    if (!parsed.ok) throw new Error('format');
    expect(parsed.entries).toEqual([]);
    expect(parsed.dropped).toBe(1);
  });

  it('says which live local entries a joined floor removed, with that floor, so the writer can be told', () => {
    const merged = mergeState(live(), {}, [], { [hashKey(K)]: 2 });
    expect(merged.removed.map((x) => x.entry.k)).toEqual([K]);
    expect(merged.removed[0].entry.d).toBe('me');
    expect(merged.removed[0].floor).toBe(2);
  });

  it('a snapshot of 5000 floors with 7-digit counters and 120 KB of entries stays under its stated ceiling', () => {
    const floors: Record<string, number> = {};
    for (let i = 0; i < MAX_FLOORS; i++) floors[i.toString(16).padStart(16, '0')] = 1_000_000 + i;
    let layer = emptyLayer();
    for (let i = 0; layer.size < 400 && i < 2000; i++) {
      const edit = editLayer(
        layer,
        entryKey('n', sessionIdOf('l1', `u${i}`, 't')!),
        { at: AT, t: 'x'.repeat(250) },
        'dev'
      );
      if (edit.ok) layer = edit.layer;
    }
    const size = encodeSnapshot(layer, 'dev', floors).length;
    // The ceiling: the layer budget plus the floors' own room (5000 x ~29 chars), stated, not measured away.
    expect(size).toBeLessThanOrEqual(MAX_SNAPSHOT_CHARS + 5000 * 30);
    expect(size).toBeGreaterThan(5000 * 28);
  });

  it('merging floors and entries gives the same result in any order, and twice changes nothing', () => {
    const wire = { [hashKey(K)]: 4 };
    const entry: LayerEntry = { k: K, r: 3, d: 'x', v: { at: AT, t: 't' } };
    const a = mergeState(mergeState(emptyLayer(), {}, [entry], {}).layer, {}, [], wire);
    const b = mergeState(emptyLayer(), {}, [entry], wire);
    expect([...a.layer.keys()]).toEqual([...b.layer.keys()]);
    expect(a.floors).toEqual(b.floors);
    expect(mergeState(b.layer, b.floors, [entry], wire).changed).toBe(false);
  });

  it('refuses a deletion at the cap, visibly, and still deletes when the key already has a floor', () => {
    const full: Record<string, number> = {};
    for (let i = 0; i < MAX_FLOORS; i++) full[i.toString(16).padStart(16, '0')] = 1;
    expect(editLayer(live(), K, null, 'me', undefined, full)).toEqual({
      ok: false,
      reason: 'floors_full',
    });
    expect(editLayer(live(), K, null, 'me', undefined, { ...full, [hashKey(K)]: 1 }).ok).toBe(true);
  });

  it('holds a join to the cap keeping the highest counters, and says what it left out', () => {
    const wire: Record<string, number> = {};
    for (let i = 0; i < MAX_FLOORS + 3; i++) wire[i.toString(16).padStart(16, '0')] = 1 + (i % 7);
    wire[hashKey(linkFloorKey('l1'))] = LINK_FLOOR;
    const merged = mergeState(emptyLayer(), {}, [], wire);
    expect(Object.keys(merged.floors)).toHaveLength(MAX_FLOORS);
    expect(merged.floorsDropped).toBe(4);
    expect(merged.floors[hashKey(linkFloorKey('l1'))]).toBe(LINK_FLOOR); // a removed link outranks every note
    expect(Math.min(...Object.values(merged.floors))).toBeGreaterThanOrEqual(1);
  });

  it('a removed link refuses the hides and notes of that link at any counter, and nothing else', () => {
    const floors = { [hashKey(linkFloorKey('l1'))]: LINK_FLOOR };
    const mk = (k: string): LayerEntry => ({ k, r: 9, d: 'x', v: { at: AT, t: 't' } });
    const merged = mergeState(
      emptyLayer(),
      floors,
      [mk('n:l1|u|o'), mk('n:l2|u|o'), { k: 'h:l1|u|o', r: 9, d: 'x', v: { at: AT } }],
      {}
    );
    expect([...merged.layer.keys()]).toEqual(['n:l2|u|o']);
  });

  it('encodes the floors with the snapshot but outside the layer budget, and reads them back', () => {
    const { layer, floors } = del(live());
    const json = encodeSnapshot(layer, 'me', floors);
    const parsed = parseSnapshot(JSON.parse(json));
    expect(parsed.ok && parsed.floors).toEqual(floors);
    expect(encodeSnapshot(layer, 'me')).not.toContain('"f"');
    const bad = parseSnapshot({ v: 1, d: 'x', e: [], f: { nothash: 3, [hashKey(K)]: 0.5 } });
    expect(bad.ok && Object.keys(bad.floors)).toEqual([]);
    expect(bad.ok && bad.dropped).toBe(2);
  });
});
