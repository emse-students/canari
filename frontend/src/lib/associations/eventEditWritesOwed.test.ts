// @vitest-environment happy-dom
/**
 * AN EVENT EDIT AS AN OWED WRITE (offline audit row 28): kept on the device before the first attempt,
 * latest wins per event, sent once however many triggers fire, a refusal handed back to the form (live)
 * or told in a toast (replay), an event already gone settled quietly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ update: vi.fn(), showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  updateAssociationCalendarEvent: h.update,
}));
vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
vi.mock('$lib/utils/graine/salonSendGate', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/graine/salonSendGate')>()),
  whenSalonSendable: vi.fn(),
}));

import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  flushOwedWrites,
  listOwedWrites,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { m } from '$lib/paraglide/messages';
import { planEventEdit, saveEventEdit, tapEventEdit } from './eventEditWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
const refusal = (status: number, code: string | null = null) =>
  Promise.reject(new ApiRefusalError(status, code, `refused ${status}`));

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('an event edit tapped with no network', () => {
  it('is kept, sent once at the reconnect, and latest wins per event', async () => {
    h.update.mockImplementation(unreachable);
    expect((await tapEventEdit(ME, 'a1', 'e1', { title: 'one' }, 'one')).result).toBe('pending');
    expect((await tapEventEdit(ME, 'a1', 'e1', { title: 'two' }, 'two')).result).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);

    h.update.mockReset().mockResolvedValue({});
    await flushOwedWrites(ME, 'reconnect');
    await flushOwedWrites(ME, 'reconnect');
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.update).toHaveBeenCalledWith('a1', 'e1', { title: 'two' });
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('survives a kill: the entry is re-read from the device and replayed', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'a1', 'e1', { title: 'x' }, 'x');
    resetOwedWritesForTest({ handlers: true });
    registerOwedWriteHandlers();
    h.update.mockReset().mockResolvedValue({});
    await flushOwedWrites(ME, 'start');
    expect(h.update).toHaveBeenCalledTimes(1);
  });
});

describe('a refusal', () => {
  it('is handed back to the live form, which keeps what was typed, and leaves nothing owed', async () => {
    h.update.mockImplementation(() => refusal(403));
    const tap = await tapEventEdit(ME, 'a1', 'e1', { title: 'x' }, 'x');
    expect(tap.result).toBe('dropped');
    expect(tap.refusal).toBeInstanceOf(ApiRefusalError);
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('is told in a toast when a replay meets it', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'a1', 'e1', { title: 'Soiree' }, 'Soiree');
    h.update.mockReset().mockImplementation(() => refusal(403));
    await flushOwedWrites(ME, 'reconnect');
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(h.showToast.mock.calls[0]?.[0]).toContain('Soiree');
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('is not a verdict when the server is down: the edit stays owed', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'a1', 'e1', { title: 'x' }, 'x');
    h.update.mockReset().mockImplementation(() => refusal(503));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toHaveLength(1);
  });

  it('is told, never settled silently, when the event is gone (replay)', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'a1', 'e1', { title: 'Soiree' }, 'Soiree');
    h.update.mockReset().mockImplementation(() => refusal(404, 'EVENT_NOT_FOUND'));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(h.showToast.mock.calls[0]?.[0]).toBe(m.event_edit_gone({ title: 'Soiree' }));
  });

  it('is told too on a 404 for a wrong association (no EVENT_NOT_FOUND code)', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'wrong', 'e1', { title: 'Soiree' }, 'Soiree');
    h.update.mockReset().mockImplementation(() => refusal(404, 'ASSOCIATION_NOT_FOUND'));
    await flushOwedWrites(ME, 'reconnect');
    expect(h.showToast.mock.calls[0]?.[0]).toBe(m.event_edit_not_applied({ title: 'Soiree' }));
  });

  it('hands a live 404 back to the form instead of closing it as saved', async () => {
    h.update.mockImplementation(() => refusal(404, 'EVENT_NOT_FOUND'));
    const tap = await tapEventEdit(ME, 'a1', 'e1', { title: 'x' }, 'x');
    expect(tap.result).toBe('dropped');
    expect((tap.refusal as ApiRefusalError).code).toBe('EVENT_NOT_FOUND');
  });

  it('tells "changed meanwhile" on a replayed 409 EVENT_EDIT_STALE and keeps nothing owed', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'a1', 'e1', { title: 'Soiree' }, 'Soiree');
    h.update.mockReset().mockImplementation(() => refusal(409, 'EVENT_EDIT_STALE'));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast.mock.calls[0]?.[0]).toBe(m.event_edit_stale({ title: 'Soiree' }));
  });
});

describe('planEventEdit', () => {
  const original = {
    title: 'Soiree',
    description: undefined,
    startsAt: '2026-12-30T19:00:00.000Z',
    endsAt: undefined,
    kind: 'event' as const,
    coOwnerIds: ['x'],
    recurrence: null,
  };

  it('owes ONLY the changed fields, with the value each had as its base', () => {
    const plan = planEventEdit({ ...original, title: 'Soiree 2' }, original);
    expect(plan).toEqual({
      kind: 'owed',
      update: { title: 'Soiree 2', base: { title: 'Soiree' } },
    });
  });

  it('owes a date move with its previous date as base, nothing else', () => {
    const plan = planEventEdit({ ...original, startsAt: '2027-01-02T19:00:00.000Z' }, original);
    expect(plan).toEqual({
      kind: 'owed',
      update: { startsAt: '2027-01-02T19:00:00.000Z', base: { startsAt: original.startsAt } },
    });
  });

  it('treats an empty description and a missing one as the same', () => {
    expect(planEventEdit({ ...original, description: '' }, original)).toEqual({ kind: 'none' });
  });

  it('never owes an edit that changes a co-organiser or a recurrence (a withdrawal is not undone)', () => {
    expect(planEventEdit({ ...original, coOwnerIds: [] }, original)).toEqual({ kind: 'direct' });
    expect(
      planEventEdit({ ...original, title: 'y', recurrence: { freq: 'weekly' } as never }, original)
    ).toEqual({ kind: 'direct' });
  });

  it('never owes a date of a recurring event (the server would drop it), but owes its text', () => {
    const series = { ...original, recurrence: { freq: 'weekly' } as never };
    expect(planEventEdit({ ...series, startsAt: '2027-01-02T19:00:00.000Z' }, series)).toEqual({
      kind: 'direct',
    });
    expect(planEventEdit({ ...series, endsAt: '2027-01-02T21:00:00.000Z' }, series)).toEqual({
      kind: 'direct',
    });
    expect(planEventEdit({ ...series, title: 'new' }, series)).toEqual({
      kind: 'owed',
      update: { title: 'new', base: { title: 'Soiree' } },
    });
  });

  it('sends nothing owed for the co-organisers when only the title changed', () => {
    const plan = planEventEdit({ ...original, title: 'z' }, original);
    expect(plan.kind === 'owed' && 'coOwnerIds' in plan.update).toBe(false);
  });
});

describe('saveEventEdit', () => {
  const orig = { title: 'x', coOwnerIds: [] as string[] };

  it('says "kept" when owed and throws the refusal when dropped', async () => {
    h.update.mockImplementation(unreachable);
    await saveEventEdit(ME, 'a1', 'e1', { ...orig, title: 'y' }, orig, 'y');
    expect(h.showToast).toHaveBeenCalledTimes(1);
    h.update.mockReset().mockImplementation(() => refusal(403));
    await expect(
      saveEventEdit(ME, 'a1', 'e2', { ...orig, title: 'z' }, orig, 'z')
    ).rejects.toBeInstanceOf(ApiRefusalError);
  });

  it('sends only the changed fields plus the base, never the form', async () => {
    h.update.mockResolvedValue({});
    await saveEventEdit(ME, 'a1', 'e1', { ...orig, title: 'y' }, orig, 'y');
    expect(h.update).toHaveBeenCalledWith('a1', 'e1', { title: 'y', base: { title: 'x' } });
  });

  it('sends a non-owable change directly, whole, and surfaces the failure', async () => {
    h.update.mockImplementation(unreachable);
    await expect(
      saveEventEdit(ME, 'a1', 'e1', { ...orig, coOwnerIds: ['n'] }, orig, 'x')
    ).rejects.toBeInstanceOf(TransportFailureError);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('sends nothing when nothing changed', async () => {
    await saveEventEdit(ME, 'a1', 'e1', { ...orig }, orig, 'x');
    expect(h.update).not.toHaveBeenCalled();
  });

  it('goes straight to the server with no account', async () => {
    h.update.mockResolvedValue({});
    await saveEventEdit(null, 'a1', 'e1', { ...orig, title: 'y' }, orig, 'y');
    expect(h.update).toHaveBeenCalledWith('a1', 'e1', { ...orig, title: 'y' });
  });
});
