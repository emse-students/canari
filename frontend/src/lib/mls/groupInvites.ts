import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';

/** Shareable invite links for MLS group chats (server only queues a pending add; members do the crypto). */

/**
 * What `GET mls/group-invites/:token` answers. NO NAME (sealed names, slice C): the server knows
 * none - a card reads it from the link's `#fragment` (`groupInviteName.ts`).
 */
export interface GroupInvitePreview {
  valid: boolean;
  groupId: string | null;
}

/** Creates a shareable invite-link token for a group (caller must be a member). */
export async function createGroupInvite(
  groupId: string,
  opts?: { expiresAt?: string | null; maxUses?: number | null }
): Promise<{ token: string }> {
  const res = await apiFetch(
    `${deliveryUrl()}/api/mls/groups/${encodeURIComponent(groupId)}/invites`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    }
  );
  if (!res.ok) throw await refusalFromResponse(res, 'Invite link creation failed');
  return res.json() as Promise<{ token: string }>;
}

/** Previews a group invite (its validity) before joining. */
export async function getGroupInvitePreview(token: string): Promise<GroupInvitePreview> {
  const res = await apiFetch(`${deliveryUrl()}/api/mls/group-invites/${encodeURIComponent(token)}`);
  if (!res.ok) throw await refusalFromResponse(res, 'Invite lookup failed');
  return res.json() as Promise<GroupInvitePreview>;
}

/**
 * Accepts a group invite. The server queues a pending membership; an online member
 * adds the user (Add + Welcome) shortly after, and the conversation then appears.
 */
export async function acceptGroupInvite(
  token: string
): Promise<{ groupId: string; alreadyMember: boolean }> {
  const res = await apiFetch(
    `${deliveryUrl()}/api/mls/group-invites/${encodeURIComponent(token)}/accept`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusalFromResponse(res, 'Group invite accept refused');
  return res.json() as Promise<{ groupId: string; alreadyMember: boolean }>;
}
