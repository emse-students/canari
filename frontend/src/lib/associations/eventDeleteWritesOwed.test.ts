// @vitest-environment happy-dom
/**
 * AN EVENT DELETE AND A ROLE HISTORY DELETE AS OWED WRITES (offline audit rows 28, 40): kept on the
 * device before the first attempt, sent once however many triggers fire, replayed after a kill, an
 * already-gone target settled (404), a refusal told (never a silent drop) and the owed delete hidden
 * from the agenda and the profile list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ deleteEvent: vi.fn(), deleteRole: vi.fn(), showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  deleteAssociationCalendarEvent: h.deleteEvent,
}));
vi.mock('$lib/profile/api', async (orig) => ({
  ...(await orig<typeof import('$lib/profile/api')>()),
  deleteMyRoleHistory: h.deleteRole,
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
import {
  isEventDeleteOwed,
  tapEventDelete,
  withoutOwedEventDeletes,
} from './eventDeleteWritesOwed';
import { isRoleHistoryDeleteOwed, tapRoleHistoryDelete } from '$lib/profile/roleHistoryDeleteOwed';

const ME = 'Member-1';
const ev = { associationId: 'a1', id: 'e1', title: 'Soiree' };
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

describe('an event delete tapped with no network', () => {
  it('goes at once online', async () => {
    h.deleteEvent.mockResolvedValue({ ok: true });
    expect(await tapEventDelete(ME, ev)).toBe('sent');
    expect(h.deleteEvent).toHaveBeenCalledWith('a1', 'e1');
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('is kept, hidden from the agenda, survives a kill and is sent ONCE at the reconnect', async () => {
    h.deleteEvent.mockImplementationOnce(unreachable);
    expect(await tapEventDelete(ME, ev)).toBe('pending');
    expect(isEventDeleteOwed(ME, 'a1', 'e1')).toBe(true);
    expect(withoutOwedEventDeletes([ev, { ...ev, id: 'e2' }]).map((e) => e.id)).toEqual(['e2']);

    resetOwedWritesForTest(); // the kill: the ledger stays on the device
    registerOwedWriteHandlers();
    h.deleteEvent.mockReset().mockResolvedValue({ ok: true });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'session start');
    expect(h.deleteEvent).toHaveBeenCalledTimes(1);
    expect(isEventDeleteOwed(ME, 'a1', 'e1')).toBe(false);
    expect(withoutOwedEventDeletes([ev])).toHaveLength(1);
  });

  it('is settled when the event is already gone (404)', async () => {
    h.deleteEvent.mockImplementationOnce(() => refusal(404));
    expect(await tapEventDelete(ME, ev)).toBe('sent');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('is refused for good on a 403: told by name, dropped, the event is back', async () => {
    h.deleteEvent.mockImplementationOnce(() => refusal(403));
    expect(await tapEventDelete(ME, ev)).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(
      m.asso_calendar_delete_not_applied({ title: 'Soiree' }),
      'error'
    );
    expect(withoutOwedEventDeletes([ev])).toHaveLength(1);
  });

  it('stays owed on a 503: a down server is not a verdict', async () => {
    h.deleteEvent.mockImplementationOnce(() => refusal(503));
    expect(await tapEventDelete(ME, ev)).toBe('pending');
    expect(h.showToast).not.toHaveBeenCalled();
  });
});

describe('a role history delete', () => {
  const entry = { id: 'r1', roleTitle: 'Tresorier' };

  it('is kept offline, hidden, and sent once at the reconnect', async () => {
    h.deleteRole.mockImplementationOnce(unreachable);
    expect(await tapRoleHistoryDelete(ME, entry)).toBe('pending');
    expect(isRoleHistoryDeleteOwed(ME, 'r1')).toBe(true);
    h.deleteRole.mockReset().mockResolvedValue(undefined);
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    expect(h.deleteRole).toHaveBeenCalledTimes(1);
    expect(isRoleHistoryDeleteOwed(ME, 'r1')).toBe(false);
  });

  it('is settled on a 404 and told on a 403', async () => {
    h.deleteRole.mockImplementationOnce(() => refusal(404));
    expect(await tapRoleHistoryDelete(ME, entry)).toBe('sent');
    expect(h.showToast).not.toHaveBeenCalled();
    h.deleteRole.mockImplementationOnce(() => refusal(403));
    expect(await tapRoleHistoryDelete(ME, entry)).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(
      m.profile_role_history_delete_not_applied({ title: 'Tresorier' }),
      'error'
    );
  });
});
