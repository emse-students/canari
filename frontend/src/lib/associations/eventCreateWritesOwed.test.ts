// @vitest-environment happy-dom
/**
 * AN EVENT CREATE AS AN OWED WRITE (offline audit row 36): kept on the device under the id the device
 * minted BEFORE the first attempt, sent under that SAME id on every resend (the server's claim makes
 * the resends one event), told when the server refuses, and kept when it is merely down.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ create: vi.fn(), showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  createAssociationCalendarEvent: h.create,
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
import { saveEventCreate, tapEventCreate } from './eventCreateWritesOwed';

const ME = 'Member-1';
const FORM = { title: 'Gala', startsAt: '2026-10-06T18:00:00.000Z' };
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

describe('an event create tapped with no network', () => {
  it('is kept, and every send carries the SAME id the device minted', async () => {
    h.create.mockImplementation(unreachable);
    expect((await tapEventCreate(ME, 'a1', FORM, 'Gala')).result).toBe('pending');
    const firstId = h.create.mock.calls[0]?.[1]?.id as string;
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);
    expect(listOwedWrites(ME)).toHaveLength(1);

    h.create.mockReset().mockResolvedValue({});
    await flushOwedWrites(ME, 'reconnect');
    await flushOwedWrites(ME, 'reconnect');
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create).toHaveBeenCalledWith('a1', { ...FORM, id: firstId });
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('survives a kill: replayed from the device under the same id', async () => {
    h.create.mockImplementation(unreachable);
    await tapEventCreate(ME, 'a1', FORM, 'Gala');
    const id = h.create.mock.calls[0]?.[1]?.id as string;
    resetOwedWritesForTest({ handlers: true });
    registerOwedWriteHandlers();
    h.create.mockReset().mockResolvedValue({});
    await flushOwedWrites(ME, 'start');
    expect(h.create.mock.calls[0]?.[1]?.id).toBe(id);
  });

  it('two events are two entries, never one replacing the other', async () => {
    h.create.mockImplementation(unreachable);
    await tapEventCreate(ME, 'a1', FORM, 'Gala');
    await tapEventCreate(ME, 'a1', { ...FORM, title: 'Soiree' }, 'Soiree');
    expect(listOwedWrites(ME)).toHaveLength(2);
  });
});

describe('a refusal', () => {
  it('is handed back to the live form and leaves nothing owed', async () => {
    h.create.mockImplementation(() => refusal(403));
    const tap = await tapEventCreate(ME, 'a1', FORM, 'Gala');
    expect(tap.result).toBe('dropped');
    expect(tap.refusal).toBeInstanceOf(ApiRefusalError);
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('is told when a replay meets a 410: the event was deleted meanwhile', async () => {
    h.create.mockImplementation(unreachable);
    await tapEventCreate(ME, 'a1', FORM, 'Gala');
    h.create.mockReset().mockImplementation(() => refusal(410, 'EVENT_DELETED'));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast.mock.calls[0]?.[0]).toBe(m.event_create_gone({ title: 'Gala' }));
  });

  it('is not a verdict when the server is down: the event stays owed', async () => {
    h.create.mockImplementation(unreachable);
    await tapEventCreate(ME, 'a1', FORM, 'Gala');
    h.create.mockReset().mockImplementation(() => refusal(503));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toHaveLength(1);
  });
});

describe('saveEventCreate', () => {
  it('with no account sends directly, with no id', async () => {
    h.create.mockResolvedValue({});
    await saveEventCreate(null, 'a1', FORM, 'Gala');
    expect(h.create).toHaveBeenCalledWith('a1', FORM);
  });

  it('says "kept" when only owed and throws the refusal back into the form', async () => {
    h.create.mockImplementation(unreachable);
    await saveEventCreate(ME, 'a1', FORM, 'Gala');
    expect(h.showToast.mock.calls[0]?.[0]).toBe(m.event_create_owed());
    h.create.mockReset().mockImplementation(() => refusal(403));
    await expect(saveEventCreate(ME, 'a1', FORM, 'Soiree')).rejects.toBeInstanceOf(ApiRefusalError);
  });
});
