// @vitest-environment happy-dom
/**
 * The gestures of the personal layer and the silent purge, over the real sealed copy and the real sync
 * (one device, one carrier). The purge is also driven through `openTimetable`, the way a read reaches it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchTimetableAccount: vi.fn(),
  fetchTimetableEvents: vi.fn(),
  setTimetableEnabled: vi.fn(),
  updateTimetableLink: vi.fn(),
  addTimetableLink: vi.fn(),
  removeTimetableLink: vi.fn(),
}));
vi.mock('./api', () => api);

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import type { LinkRead, TimetableRead } from './api';
import { entryKey, sessionIdOf, valueOf } from './personalLayer';
import { hashKey } from './personalFloors';
import {
  flushPersonalLayer,
  loadPersisted,
  resetPersonalLayerSyncForTests,
  setPersonalCarrier,
  setPersonalClockForTests,
} from './personalLayerSync';
import {
  announceLinkEntries,
  addOwnSlot,
  attachPersonalLayer,
  colourOverrides,
  hiddenSessions,
  isAnnotatable,
  noteOfEvent,
  ownSlotIdOf,
  hideSession,
  isHidden,
  noteOf,
  ownSlots,
  personalLayer,
  removeOwnSlot,
  resetPersonalLayerStoreForTests,
  setNote,
  setSubjectColour,
  showSession,
  subjectColourOf,
} from './personalLayerStore.svelte';
import {
  dropLink,
  loadTimetableAccount,
  openTimetable,
  resetTimetableForTests,
} from './timetableStore.svelte';
import type { CalEvent } from './timetableLogic';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const sent: string[] = [];
/** The device clock the layer reads (a day matters to the purge): a test moves it, never the real one. */
let clockMs = Date.parse('2026-12-19T10:00:00.000Z');
/** The identity of the file the next reads see: a new one stands for the school republishing its export. */
let fileId = 1;
const nextDay = () => {
  clockMs += 86_400_000;
  fileId += 1;
};

const lesson = (occ: string): CalEvent => ({
  key: occ,
  linkId: 'l1',
  linkName: 'EDT',
  color: '#000',
  uid: 'u1',
  occ,
  title: 'Maths',
  allDay: false,
  start: new Date('2026-12-21T08:00:00.000Z'),
  end: new Date('2026-12-21T10:00:00.000Z'),
  room: null,
  description: null,
  teacher: null,
});

beforeEach(async () => {
  localStorage.clear();
  sent.length = 0;
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetPersonalLayerSyncForTests();
  clockMs = Date.parse('2026-12-19T10:00:00.000Z');
  fileId = 1;
  setPersonalClockForTests(() => clockMs);
  resetPersonalLayerStoreForTests();
  resetTimetableForTests();
  setCurrentUserId('u1');
  setPersonalCarrier({
    deviceId: 'devA',
    deviceKey: () => KEY,
    findSelf: async () => 'self-1',
    ensureSelf: async () => 'self-1',
    send: async (_k, json) => (sent.push(json), true),
  });
  await attachPersonalLayer();
});

afterEach(() => vi.restoreAllMocks());

describe('a screen opened before the device key exists', () => {
  it('loads the kept layer when the carrier arrives with its key, not only on the next opening', async () => {
    await hideSession(lesson('t1'));
    // The flush the edit started ends first, or its late answer would land in the cold start below.
    await flushPersonalLayer();
    // A cold start: the sealed copy is on disk, the session carries no device key yet, a screen asks.
    resetPersonalLayerSyncForTests();
    resetPersonalLayerStoreForTests();
    setCurrentUserId('u1');
    setPersonalCarrier({
      deviceId: 'devA',
      deviceKey: () => null,
      findSelf: async () => 'self-1',
      ensureSelf: async () => 'self-1',
      send: async (_k, json) => (sent.push(json), true),
    });
    await attachPersonalLayer();
    expect(hiddenSessions()).toHaveLength(0);
    // The session unlocks: the carrier is registered again with its key.
    setPersonalCarrier({
      deviceId: 'devA',
      deviceKey: () => KEY,
      findSelf: async () => 'self-1',
      ensureSelf: async () => 'self-1',
      send: async (_k, json) => (sent.push(json), true),
    });
    await vi.waitFor(() => expect(hiddenSessions()).toHaveLength(1));
  });
});

describe('the gestures', () => {
  it('hides ONE session and shows it again', async () => {
    const id = sessionIdOf('l1', 'u1', 't1')!;
    expect((await hideSession(lesson('t1'))).ok).toBe(true);
    expect(isHidden(id)).toBe(true);
    expect(isHidden(sessionIdOf('l1', 'u1', 't2')!)).toBe(false);
    expect((await showSession(id)).ok).toBe(true);
    expect(isHidden(id)).toBe(false);
  });

  it('sets a note, trims it, and removes it with an empty text', async () => {
    const id = sessionIdOf('l1', 'u1', 't1')!;
    await setNote(lesson('t1'), '  apporter la calculatrice ');
    expect(noteOf(id)).toBe('apporter la calculatrice');
    await setNote(lesson('t1'), '   ');
    expect(noteOf(id)).toBeNull();
  });

  it('refuses a change on a lesson with no stable identity', async () => {
    const old = { ...lesson('t1'), occ: null };
    expect(await hideSession(old)).toEqual({ ok: false, reason: 'invalid' });
    expect(await setNote(old, 'x')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('adds and removes an own slot, and sets and resets a subject colour', async () => {
    await addOwnSlot({
      t: 'Sport',
      s: '2026-12-22T17:00:00.000Z',
      e: '2026-12-22T18:00:00.000Z',
      ad: false,
    });
    expect(ownSlots()).toHaveLength(1);
    await removeOwnSlot(ownSlots()[0].id);
    expect(ownSlots()).toHaveLength(0);
    await setSubjectColour('maths', 4);
    expect(subjectColourOf('maths')).toBe('subject-4');
    expect(colourOverrides()).toEqual({ maths: 4 });
    await setSubjectColour('maths', null);
    expect(subjectColourOf('maths')).toBeNull();
    expect(colourOverrides()).toEqual({});
  });

  it('lists the hidden sessions with the title they carried, newest first, and not the ones shown again', async () => {
    await hideSession(lesson('t1'));
    await hideSession({ ...lesson('t2'), start: new Date('2026-12-28T08:00:00.000Z') });
    const list = hiddenSessions();
    expect(list.map((h) => h.id)).toEqual([
      sessionIdOf('l1', 'u1', 't2')!,
      sessionIdOf('l1', 'u1', 't1')!,
    ]);
    expect(list[0].title).toBe('Maths');
    await showSession(list[0].id);
    expect(hiddenSessions()).toHaveLength(1);
  });

  it('reads a note and an identity from a lesson, and an own slot id from its event', async () => {
    await setNote(lesson('t1'), 'salle 12');
    expect(noteOfEvent(lesson('t1'))).toBe('salle 12');
    expect(noteOfEvent(lesson('t2'))).toBeNull();
    expect(isAnnotatable(lesson('t1'))).toBe(true);
    expect(isAnnotatable({ ...lesson('t1'), occ: null })).toBe(false);
    expect(ownSlotIdOf({ ...lesson('t1'), linkId: 'own', key: 'own:abc' })).toBe('abc');
    expect(ownSlotIdOf(lesson('t1'))).toBeNull();
  });

  it('keeps an unknown colour token out of the overrides, so the automatic colour applies', async () => {
    await setSubjectColour('maths', 3);
    const { editPersonalLayer } = await import('./personalLayerSync');
    await editPersonalLayer(entryKey('c', 'physique'), { c: 'subject-99' });
    expect(colourOverrides()).toEqual({ maths: 3 });
  });

  it('tells the other devices after each gesture', async () => {
    await hideSession(lesson('t1'));
    const hide = entryKey('h', sessionIdOf('l1', 'u1', 't1')!);
    // The opening may announce an empty snapshot first: wait for the one that carries the gesture.
    await vi.waitFor(() => expect(sent.some((j) => j.includes(hide))).toBe(true));
    const frame = JSON.parse(sent.find((j) => j.includes(hide))!);
    expect(frame).toMatchObject({ v: 1, d: 'devA' });
    expect(frame.e.map((e: { k: string }) => e.k)).toContain(hide);
  });
});

const PRESENT = {
  uid: 'here',
  occ: '',
  title: 'Maths',
  start: '2026-11-09T08:00:00.000Z',
  end: '2026-11-09T10:00:00.000Z',
  allDay: false,
  room: null,
  description: null,
  teacher: null,
};

describe('the silent purge, through a read', () => {
  const gone = sessionIdOf('l1', 'gone', '')!;
  const read = (over: Partial<LinkRead> = {}): TimetableRead => ({
    from: '2026-09-01T00:00:00.000Z',
    to: '2027-05-01T00:00:00.000Z',
    links: [
      {
        linkId: 'l1',
        status: 'ok',
        truncated: false,
        skipped: 0,
        unsupported: 0,
        // What else the export says changes with `fileId`: a different state of the school's file.
        get events() {
          return [PRESENT, { ...PRESENT, uid: `state-${fileId}` }];
        },
        ...over,
      },
    ],
  });
  const account = {
    enabled: true,
    links: [{ id: 'l1', name: 'EDT', color: '#000', hidden: false, maskedUrl: 'x' }],
  };

  async function noteOnVanishedSession() {
    api.fetchTimetableAccount.mockResolvedValue(account);
    await loadTimetableAccount();
    await setNote(
      { ...lesson(''), uid: 'gone', occ: '', start: new Date('2026-11-09T08:00:00.000Z') },
      'old'
    );
    expect(noteOf(gone)).toBe('old');
  }

  it('erases the note of a session two successive successful reads no longer have, not one', async () => {
    await noteOnVanishedSession();
    api.fetchTimetableEvents.mockResolvedValue(read());
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    // One read only records the absence (durable): a school feed that blinked loses nothing.
    expect(noteOf(gone)).toBe('old');
    // The SAME file read again, even much later, is the same sighting (a half-published file).
    clockMs += 3 * 86_400_000;
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    expect(noteOf(gone)).toBe('old');
    // A read of a DIFFERENT state of the file is the second sighting.
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    expect(noteOf(gone)).toBeNull();
    expect(valueOf(personalLayer(), entryKey('n', gone))).toBeNull();
  });

  it('keeps a note while its lesson is still in the read, however many different reads pass', async () => {
    await noteOnVanishedSession();
    for (let i = 0; i < 4; i += 1) {
      api.fetchTimetableEvents.mockResolvedValue(
        read({
          events: [PRESENT, { ...PRESENT, uid: 'gone', occ: '' }, { ...PRESENT, uid: `s${i}` }],
        })
      );
      nextDay();
      await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    }
    expect(noteOf(gone)).toBe('old');
  });

  it('removing the link deletes its notes with it, and an absence never does', async () => {
    await noteOnVanishedSession();
    // The account no longer lists the link: reads say nothing about it, however often.
    api.fetchTimetableAccount.mockResolvedValue({ enabled: true, links: [] });
    await loadTimetableAccount();
    for (let i = 0; i < 3; i += 1) {
      api.fetchTimetableEvents.mockResolvedValue({ from: read().from, to: read().to, links: [] });
      nextDay();
      await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    }
    expect(noteOf(gone)).toBe('old');
    // The member removes the link on purpose: the notes go with it.
    api.removeTimetableLink.mockResolvedValue({ enabled: true, links: [] });
    // The confirmation counts from the SEALED copy (here the store's own is loaded, but it need not be).
    const announced = await announceLinkEntries('l1');
    expect(announced).toContain(entryKey('n', gone));
    await dropLink('l1', announced);
    expect(noteOf(gone)).toBeNull();
  });

  it('forgets an absence the next read does not repeat', async () => {
    await noteOnVanishedSession();
    api.fetchTimetableEvents.mockResolvedValue(read());
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    // The session is back in the second read: the first sighting is wiped, and a third read alone keeps it.
    api.fetchTimetableEvents.mockResolvedValue(
      read({ events: [PRESENT, { ...PRESENT, uid: 'gone', occ: '' }] })
    );
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    api.fetchTimetableEvents.mockResolvedValue(read());
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    expect(noteOf(gone)).toBe('old');
  });

  it('keeps it after a read that skipped events, found none, or could not count what it dropped', async () => {
    await noteOnVanishedSession();
    for (const over of [{ skipped: 1 }, { unsupported: 1 }, { events: [] }]) {
      api.fetchTimetableEvents.mockResolvedValue(read(over));
      nextDay();
      await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
      nextDay();
      await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    }
    expect(noteOf(gone)).toBe('old');
  });

  it('keeps it after a failed read, a link that could not be read, or a truncated one', async () => {
    await noteOnVanishedSession();
    api.fetchTimetableEvents.mockRejectedValue(new Error('offline'));
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    api.fetchTimetableEvents.mockResolvedValue(read({ status: 'unreachable' }));
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    api.fetchTimetableEvents.mockResolvedValue(read({ truncated: true }));
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    expect(noteOf(gone)).toBe('old');
  });

  it('purges nothing before the account itself was answered by the server in this document', async () => {
    await noteOnVanishedSession();
    resetTimetableForTests(); // a cold document: the account is not fresh
    setCurrentUserId('u1');
    api.fetchTimetableEvents.mockResolvedValue(read());
    // Twice: a guard-less purge would delete on the second read, so only the guard keeps it.
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    expect(noteOf(gone)).toBe('old');
  });

  it("purges from the layer as it is NOW, not from the screen copy: a peer's newer note survives", async () => {
    await noteOnVanishedSession();
    api.fetchTimetableEvents.mockResolvedValue(read());
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    // A peer edits the same note (counter above ours) while this screen still holds the old one.
    const { receivePersonalSnapshot } = await import('./personalLayerSync');
    await receivePersonalSnapshot('u1', KEY, 'self-1', {
      v: 1,
      d: 'devZ',
      e: [
        {
          k: entryKey('n', gone),
          r: 9,
          d: 'devZ',
          v: { at: '2026-11-09T08:00:00.000Z', t: 'peer', o: 1 },
        },
      ],
    });
    nextDay();
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    // The purge was stamped from the merged layer (r = 10, above the peer's 9): a stale-screen stamp
    // (r = 3) would LOSE to the peer's entry and the two devices would differ for ever.
    expect(noteOf(gone)).toBeNull();
    // A deleted note is a floor, not a tombstone: it sits at the merged counter plus one.
    expect(personalLayer().has(entryKey('n', gone))).toBe(false);
    const floors = (await loadPersisted('u1', KEY)).floors;
    expect(floors[hashKey(entryKey('n', gone))]).toBe(10);
  });
});

describe('removing a link announces what it takes from the SEALED copy', () => {
  const NOTE_KEY = entryKey('n', sessionIdOf('l1', 'u1', 't1')!);
  const writeNote = async () => {
    const { editPersonalLayer } = await import('./personalLayerSync');
    expect(
      (await editPersonalLayer(NOTE_KEY, { at: '2026-12-21T08:00:00.000Z', t: 'mine' })).ok
    ).toBe(true);
    // The screen's own copy is empty (the Calendrier is off, or the tap came before it loaded).
    resetPersonalLayerStoreForTests();
    expect(personalLayer().size).toBe(0);
  };

  it('counts the notes of the link although the store has not loaded them, and forgets exactly them', async () => {
    await writeNote();
    const announced = await announceLinkEntries('l1');
    expect(announced).toEqual([NOTE_KEY]);
    api.removeTimetableLink.mockResolvedValue({ enabled: true, links: [] });
    await dropLink('l1', announced);
    expect(valueOf((await loadPersisted('u1', KEY)).layer, NOTE_KEY)).toBeNull();
  });

  it('deletes nothing when nothing was announced', async () => {
    await writeNote();
    api.removeTimetableLink.mockResolvedValue({ enabled: true, links: [] });
    // Refused before the server is asked: the link stays, the notes stay.
    await expect(dropLink('l1', null)).rejects.toThrow(/refused: unreadable/);
    expect(api.removeTimetableLink).not.toHaveBeenCalled();
    expect(valueOf((await loadPersisted('u1', KEY)).layer, NOTE_KEY)).not.toBeNull();
  });
});
