/**
 * THE PLATFORM ADMIN'S SUSPENSION OF AN ACCOUNT, AND THE END-SESSIONS ACTION BESIDE IT (design of
 * 2026-12-17; charter principles 1 and 2). Like the admin flag, every write ASKS FIRST and names its
 * consequence, with buttons labelled by outcome, and nothing is sent before the confirmation
 * resolves true. A suspension REQUIRES a reason (shown to the person), checked here before anything
 * is asked or sent; the server journals it. This module is the one place the client talks to those
 * routes.
 */
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { describeRefusalCode } from '$lib/utils/refusalCodes';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { showToast } from '$lib/stores/toast.svelte';
import { getSavedUserId } from '$lib/stores/user';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/**
 * How a write ended: done, done but the account's open connections were not closed (`sockets-open`:
 * the server committed the suspension and could not tell the gateways), declined by the admin, refused by the server with a sentence, or failed.
 */
export type SuspensionOutcome =
  | 'done'
  | 'sockets-open'
  | 'cancelled'
  | 'self'
  | 'reason-required'
  | 'failed';

/** One account's suspension as the person page reads it. */
export interface SuspensionState {
  suspended: boolean;
  suspendedAt: string | null;
  reason: string | null;
}

const base = (targetId: string) => `${coreUrl()}/api/users/${encodeURIComponent(targetId)}`;

/** The suspension state of one account. Throws on a transport or status failure: the caller says so. */
export async function fetchSuspension(targetId: string): Promise<SuspensionState> {
  Log.d(`admin.suspension read target=${targetId.slice(0, 8)}`);
  const res = await apiFetch(
    `${coreUrl()}/api/users/admin/people/${encodeURIComponent(targetId)}/suspension`
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as SuspensionState;
}

/** Says why a refusal happened, from the body's `code` only; a generic line when it names none. */
async function sayRefusal(res: Response): Promise<void> {
  let code: string | null = null;
  try {
    const body = (await res.json()) as { code?: unknown };
    code = typeof body.code === 'string' ? body.code : null;
  } catch {
    Log.d(`admin.suspension refusal ${res.status} carries no JSON body`);
  }
  showToast(describeRefusalCode(code) ?? m.common_generic_error_label(), 'error');
}

/**
 * Confirms, then suspends. An empty reason is refused before the confirmation (a reason is what the
 * person is shown), and nothing is sent for the admin's own account.
 */
export async function suspendAccount(opts: {
  targetId: string;
  name: string;
  reason: string;
}): Promise<SuspensionOutcome> {
  const { targetId, name } = opts;
  const reason = opts.reason.trim();
  Log.d(`admin.suspension suspend requested target=${targetId.slice(0, 8)}`);
  if (targetId === getSavedUserId()) {
    Log.d('admin.suspension refused: own account');
    showToast(m.refusal_suspension_self(), 'error');
    return 'self';
  }
  if (!reason) {
    Log.d('admin.suspension refused: no reason');
    return 'reason-required';
  }
  const ok = await showConfirm(m.admin_suspension_confirm({ name }), {
    confirmLabel: m.admin_suspension_confirm_button(),
    cancelLabel: m.admin_suspension_keep_button(),
    danger: true,
  });
  if (!ok) {
    Log.d('admin.suspension cancelled: nothing sent');
    return 'cancelled';
  }
  try {
    const res = await apiFetch(`${base(targetId)}/suspension`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      Log.d(`admin.suspension suspend refused HTTP ${res.status}`);
      await sayRefusal(res);
      return 'failed';
    }
    // `socketsClosed` is false only when the server could not tell the gateways: the suspension
    // stands and the page offers "close their open connections".
    let socketsClosed = true;
    try {
      socketsClosed = ((await res.json()) as { socketsClosed?: unknown }).socketsClosed !== false;
    } catch {
      Log.d('admin.suspension suspend answer carries no JSON body - sockets taken as closed');
    }
    if (!socketsClosed) {
      Log.d('admin.suspension done, open sockets NOT closed');
      showToast(m.admin_suspension_done_sockets_open(), 'error');
      return 'sockets-open';
    }
    showToast(m.admin_suspension_done(), 'info');
    return 'done';
  } catch (e) {
    Log.d('admin.suspension suspend failed', e);
    showToast(m.common_generic_error_label(), 'error');
    return 'failed';
  }
}

/** Confirms, then lifts the suspension. The ended sessions do not come back: the person signs in again. */
export async function liftSuspension(opts: {
  targetId: string;
  name: string;
}): Promise<SuspensionOutcome> {
  const { targetId, name } = opts;
  Log.d(`admin.suspension lift requested target=${targetId.slice(0, 8)}`);
  const ok = await showConfirm(m.admin_suspension_lift_confirm({ name }), {
    confirmLabel: m.admin_suspension_lift_button(),
    cancelLabel: m.admin_suspension_keep_button(),
  });
  if (!ok) {
    Log.d('admin.suspension lift cancelled: nothing sent');
    return 'cancelled';
  }
  try {
    const res = await apiFetch(`${base(targetId)}/suspension`, { method: 'DELETE' });
    if (!res.ok) {
      Log.d(`admin.suspension lift refused HTTP ${res.status}`);
      await sayRefusal(res);
      return 'failed';
    }
    showToast(m.admin_suspension_lifted(), 'info');
    return 'done';
  } catch (e) {
    Log.d('admin.suspension lift failed', e);
    showToast(m.common_generic_error_label(), 'error');
    return 'failed';
  }
}

/**
 * Confirms, then asks the server to close the open connections of a SUSPENDED account again (the
 * retry of a suspension whose socket-close event failed, or a doubt). Writes nothing else: no second
 * journal row, no second end of sessions.
 */
export async function closeAccountSockets(opts: {
  targetId: string;
  name: string;
}): Promise<SuspensionOutcome> {
  const { targetId, name } = opts;
  Log.d(`admin.suspension close sockets requested target=${targetId.slice(0, 8)}`);
  const ok = await showConfirm(m.admin_suspension_close_sockets_confirm({ name }), {
    confirmLabel: m.admin_suspension_close_sockets_button(),
    cancelLabel: m.admin_suspension_keep_button(),
  });
  if (!ok) {
    Log.d('admin.suspension close sockets cancelled: nothing sent');
    return 'cancelled';
  }
  try {
    const res = await apiFetch(`${base(targetId)}/sockets/close`, { method: 'POST' });
    if (!res.ok) {
      Log.d(`admin.suspension close sockets refused HTTP ${res.status}`);
      await sayRefusal(res);
      return 'failed';
    }
    showToast(m.admin_suspension_close_sockets_done(), 'info');
    return 'done';
  } catch (e) {
    Log.d('admin.suspension close sockets failed', e);
    showToast(m.common_generic_error_label(), 'error');
    return 'failed';
  }
}

/** Confirms, then ends every session of the person (S8), without suspending the account. */
export async function endAccountSessions(opts: {
  targetId: string;
  name: string;
}): Promise<SuspensionOutcome> {
  const { targetId, name } = opts;
  Log.d(`admin.sessions end requested target=${targetId.slice(0, 8)}`);
  const ok = await showConfirm(m.admin_sessions_end_confirm({ name }), {
    confirmLabel: m.admin_sessions_end_button(),
    cancelLabel: m.admin_suspension_keep_button(),
    danger: true,
  });
  if (!ok) {
    Log.d('admin.sessions end cancelled: nothing sent');
    return 'cancelled';
  }
  try {
    const res = await apiFetch(`${base(targetId)}/sessions/end`, { method: 'POST' });
    if (!res.ok) {
      Log.d(`admin.sessions end refused HTTP ${res.status}`);
      await sayRefusal(res);
      return 'failed';
    }
    const body = (await res.json()) as { ended?: number };
    showToast(m.admin_sessions_end_done({ count: body.ended ?? 0 }), 'info');
    return 'done';
  } catch (e) {
    Log.d('admin.sessions end failed', e);
    showToast(m.common_generic_error_label(), 'error');
    return 'failed';
  }
}
