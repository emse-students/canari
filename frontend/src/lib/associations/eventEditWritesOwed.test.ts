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
import { saveEventEdit, tapEventEdit } from './eventEditWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
const refusal = (status: number) =>
  Promise.reject(new ApiRefusalError(status, null, `refused ${status}`));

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

  it('settles quietly on a 404: the event is gone', async () => {
    h.update.mockImplementation(unreachable);
    await tapEventEdit(ME, 'a1', 'e1', { title: 'x' }, 'x');
    h.update.mockReset().mockImplementation(() => refusal(404));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });
});

describe('saveEventEdit', () => {
  it('says "kept" when owed and throws the refusal when dropped', async () => {
    h.update.mockImplementation(unreachable);
    await saveEventEdit(ME, 'a1', 'e1', { title: 'x' }, 'x');
    expect(h.showToast).toHaveBeenCalledTimes(1);
    h.update.mockReset().mockImplementation(() => refusal(403));
    await expect(saveEventEdit(ME, 'a1', 'e2', { title: 'y' }, 'y')).rejects.toBeInstanceOf(
      ApiRefusalError
    );
  });

  it('goes straight to the server with no account', async () => {
    h.update.mockResolvedValue({});
    await saveEventEdit(null, 'a1', 'e1', { title: 'x' }, 'x');
    expect(h.update).toHaveBeenCalledWith('a1', 'e1', { title: 'x' });
    expect(listOwedWrites(ME)).toEqual([]);
  });
});
