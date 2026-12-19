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
import { resetPersonalLayerSyncForTests, setPersonalCarrier } from './personalLayerSync';
import {
  addOwnSlot,
  attachPersonalLayer,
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
  loadTimetableAccount,
  openTimetable,
  resetTimetableForTests,
} from './timetableStore.svelte';
import type { CalEvent } from './timetableLogic';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const sent: string[] = [];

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
  resetPersonalLayerStoreForTests();
  resetTimetableForTests();
  setCurrentUserId('u1');
  setPersonalCarrier({
    deviceId: 'devA',
    deviceKey: () => KEY,
    findSelf: () => 'self-1',
    ensureSelf: async () => 'self-1',
    send: async (_k, json) => (sent.push(json), true),
  });
  await attachPersonalLayer();
});

afterEach(() => vi.restoreAllMocks());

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
    await setSubjectColour('maths', 'subject-4');
    expect(subjectColourOf('maths')).toBe('subject-4');
    await setSubjectColour('maths', null);
    expect(subjectColourOf('maths')).toBeNull();
  });

  it('tells the other devices after each gesture', async () => {
    await hideSession(lesson('t1'));
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    const frame = JSON.parse(sent.at(-1)!);
    expect(frame).toMatchObject({ v: 1, d: 'devA' });
    expect(frame.e.map((e: { k: string }) => e.k)).toContain(
      entryKey('h', sessionIdOf('l1', 'u1', 't1')!)
    );
  });
});

describe('the silent purge, through a read', () => {
  const gone = sessionIdOf('l1', 'gone', '')!;
  const read = (over: Partial<LinkRead> = {}): TimetableRead => ({
    from: '2026-09-01T00:00:00.000Z',
    to: '2027-05-01T00:00:00.000Z',
    links: [{ linkId: 'l1', status: 'ok', truncated: false, events: [], ...over }],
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

  it('erases the note of a session a successful read no longer has', async () => {
    await noteOnVanishedSession();
    api.fetchTimetableEvents.mockResolvedValue(read());
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    await vi.waitFor(() => expect(noteOf(gone)).toBeNull());
    expect(valueOf(personalLayer(), entryKey('n', gone))).toBeNull();
  });

  it('keeps it after a failed read, a link that could not be read, or a truncated one', async () => {
    await noteOnVanishedSession();
    api.fetchTimetableEvents.mockRejectedValue(new Error('offline'));
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    api.fetchTimetableEvents.mockResolvedValue(read({ status: 'unreachable' }));
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    api.fetchTimetableEvents.mockResolvedValue(read({ truncated: true }));
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    await Promise.resolve();
    expect(noteOf(gone)).toBe('old');
  });

  it('purges nothing before the account itself was answered by the server in this document', async () => {
    await noteOnVanishedSession();
    resetTimetableForTests(); // a cold document: the account is not fresh
    setCurrentUserId('u1');
    api.fetchTimetableEvents.mockResolvedValue(read());
    await openTimetable(new Date('2026-11-09T00:00:00.000Z'));
    await Promise.resolve();
    expect(noteOf(gone)).toBe('old');
  });
});
