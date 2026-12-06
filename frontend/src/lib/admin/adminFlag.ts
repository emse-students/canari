/**
 * GRANTING OR REMOVING THE PLATFORM-ADMIN FLAG ASKS FIRST, AND SAYS WHAT IT WILL DO (owner decision
 * 3, 2026-12-06).
 *
 * The flag opens the whole console, and its removal ends every session of the person. A switch that
 * wrote on the first tap made that one slip away from a lock-out or an unwanted grant, so the write
 * waits for a confirmation that NAMES the consequence, with buttons labelled by outcome (NN/g:
 * "Retirer les droits" / "Ne rien changer", never "Oui" / "Non"). The server journals every
 * change (`admin_flag_changes`); this module is the one place the client asks, so the list and the
 * person page behave the same.
 */
import { apiFetch } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { showToast } from '$lib/stores/toast.svelte';
import { getSavedUserId } from '$lib/stores/user';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/** How a change ended: written, declined by the admin, refused as one's own row, or failed. */
export type AdminFlagOutcome = 'done' | 'cancelled' | 'self' | 'failed';

/** One row of the journal, ids only. */
export interface AdminFlagJournalRow {
  id: string;
  actorId: string;
  targetId: string;
  action: 'granted' | 'removed';
  at: string;
}

/**
 * Asks, then writes. Nothing is sent before the confirmation resolves true, and nothing at all for
 * the admin's own row (the server refuses it too: another administrator must do it).
 */
export async function changeAdminFlag(opts: {
  targetId: string;
  name: string;
  grant: boolean;
}): Promise<AdminFlagOutcome> {
  const { targetId, name, grant } = opts;
  Log.d(`admin.flag change requested target=${targetId.slice(0, 8)} grant=${grant}`);
  if (targetId === getSavedUserId()) {
    Log.d('admin.flag refused: own row');
    showToast(m.admin_flag_self_refused(), 'warning');
    return 'self';
  }
  const ok = await showConfirm(
    grant ? m.admin_flag_grant_confirm({ name }) : m.admin_flag_revoke_confirm({ name }),
    {
      confirmLabel: grant ? m.admin_flag_grant_button() : m.admin_flag_revoke_button(),
      cancelLabel: m.admin_flag_keep_button(),
      danger: !grant,
    }
  );
  if (!ok) {
    Log.d('admin.flag cancelled: nothing sent');
    return 'cancelled';
  }
  try {
    const res = await apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(targetId)}/admin`, {
      method: 'PATCH',
      body: JSON.stringify({ admin: grant }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    showToast(grant ? m.admin_users_granted_label() : m.admin_users_revoked_label(), 'info');
    return 'done';
  } catch (e) {
    Log.d('admin.flag write failed', e);
    showToast(m.common_generic_error_label(), 'error');
    return 'failed';
  }
}

/** One page of the journal and the cursor of the next (`null` on the last). */
export interface AdminFlagJournalPage {
  rows: AdminFlagJournalRow[];
  next: string | null;
}

/**
 * One page of the journal, newest first; `cursor` is the previous page's `next`. Throws on a
 * transport or status failure: the caller says so.
 */
export async function fetchAdminFlagJournal(cursor?: string): Promise<AdminFlagJournalPage> {
  Log.d(`admin.flag journal fetch paged=${cursor !== undefined}`);
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await apiFetch(`${coreUrl()}/api/users/admin/flag-journal${query}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as AdminFlagJournalPage;
}

/** What the server writes in place of an erased admin's id (`DELETED_ACCOUNT`). */
const DELETED_ACCOUNT = '[deleted]';

/**
 * The name the journal shows for an actor or a target: NEVER a bare id. An erased account (the
 * server's `[deleted]` marker) or one not in the loaded list reads "a deleted account", and a
 * listed person with no name reads "an unnamed account".
 */
export function journalPersonName(
  id: string,
  users: readonly { id: string; displayName?: string | null }[]
): string {
  if (id === DELETED_ACCOUNT) return m.admin_users_journal_erased_person();
  const user = users.find((u) => u.id === id);
  if (!user) return m.admin_users_journal_erased_person();
  return user.displayName?.trim() || m.admin_users_journal_unnamed_person();
}
