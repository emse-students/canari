/**
 * WHO MAY HAVE WRITTEN A SEALED NICKNAME RECORD, checked by the reader (sealed nicknames, N4
 * preparation, decided 2027-01-01 by the lead during the owner's absence, reversible).
 *
 * The server refuses a write the rule forbids (`mayWriteCommunityNickname`: a moderator any record, the
 * member named only a reset), but the reader trusts the session's endorsement only, so a STALE writer
 * (a moderator demoted since) or a lying server could name people. Before the plaintext stops being
 * served (N4) the device therefore accepts a record only when its minter is:
 *  - the MEMBER it names and the record is a RESET (a self-write is a reset only); or
 *  - a CURRENT MODERATOR of the community (`channel.moderate`, or `channel.manage` or
 *    `workspace.manage`, which subsume it - the server's own list of grants); or
 *  - the erased-account marker, which only the session's endorsement can vouch for.
 *
 * WEAKER THAN A ROLES HISTORY, AND ACCEPTED: the moderators are read from the roles and members the
 * community's detail answer serves NOW (the sealed roles record carries labels, never grants, so it
 * cannot say who moderates), not as they stood at the record's revision. So (1) a moderator demoted
 * AFTER an honest write has that record refused and the member shows no nickname until a current
 * moderator or the member rewrites it (fail closed: a name is lost, never forged); (2) a server
 * lying about roles can make its chosen account look like a moderator - it can already name
 * people today by serving the plaintext, and a history would be served by the same server.
 * Unknown moderators (the read failed) refuse every record a self-reset does not cover, for the same
 * reason. A proper roles history is the answer if either cost ever shows.
 *
 * Pure apart from the one service read, which the tests replace.
 */

import { channelService } from '$lib/services/ChannelService';
import type { OpenedNickname, OpenedNicknames } from './openedNicknames';

/** The marker an erased account's records carry as their minter (the server's `[deleted]`). */
const ERASED_MINTER = '[deleted]';

/** The permissions that grant moderation: the server's `MODERATION_GRANTING_PERMISSIONS`. */
export const MODERATION_GRANTING_PERMISSIONS = [
  'channel.moderate',
  'channel.manage',
  'workspace.manage',
] as const;

/** A list entry's identity: the user and the membership row a record is keyed by. */
export interface NicknameIdentity {
  userId: string;
  memberId?: string;
}

/**
 * The users holding a moderation grant in a community, from its detail answer (members with their
 * role ids, roles with their permissions). Null when the answer could not be read.
 */
export async function readCommunityModerators(
  workspaceId: string
): Promise<ReadonlySet<string> | null> {
  console.debug(`[STATE] reading the moderators of community ${workspaceId.slice(0, 8)}`);
  try {
    const detail = await channelService.getWorkspaceDetailById(workspaceId);
    const granting = new Set(
      (detail.roles ?? [])
        .filter((r) =>
          (r.permissions ?? []).some((p) => MODERATION_GRANTING_PERMISSIONS.includes(p as never))
        )
        .map((r) => r.id)
    );
    const moderators = new Set<string>();
    for (const m of detail.members ?? []) {
      if ((m.roleIds ?? []).some((id) => granting.has(id)))
        moderators.add(m.userId.trim().toLowerCase());
    }
    return moderators;
  } catch (e) {
    console.warn(
      `[STATE] the moderators of community ${workspaceId.slice(0, 8)} could not be read, nickname records another person wrote are not applied: ${String(e)}`
    );
    return null;
  }
}

/**
 * Keeps the opened records whose minter MAY have written them (the file comment), and drops, with a
 * line each, the others and those naming a member the list does not name (no identity: nothing to
 * check or show them against). `getModerators` is called at most once, and only when a record needs
 * it. Never throws; a dropped record leaves the plaintext naming the member.
 */
export async function authorizeOpenedNicknames(
  workspaceId: string,
  opened: OpenedNicknames,
  identities: readonly NicknameIdentity[],
  getModerators: () => Promise<ReadonlySet<string> | null> = () =>
    readCommunityModerators(workspaceId)
): Promise<OpenedNicknames> {
  console.debug(
    `[STATE] checking who wrote the ${opened.size} nickname record(s) of community ${workspaceId.slice(0, 8)}`
  );
  const userOf = new Map<string, string>();
  for (const i of identities) {
    if (i.memberId) userOf.set(i.memberId.toLowerCase(), i.userId.trim().toLowerCase());
  }
  let moderators: ReadonlySet<string> | null | undefined;
  const kept = new Map<string, OpenedNickname>();
  for (const [memberId, record] of opened) {
    const target = userOf.get(memberId);
    const minter = (record.minterUserId ?? '').trim().toLowerCase();
    if (!target) {
      console.debug(
        `[STATE] nickname record of member ${memberId.slice(0, 8)}: the list names no such member, not applied`
      );
      continue;
    }
    if (minter === ERASED_MINTER || (minter === target && record.isReset === true)) {
      kept.set(memberId, record);
      continue;
    }
    if (moderators === undefined) {
      try {
        moderators = await getModerators();
      } catch (e) {
        console.warn(`[STATE] the moderators could not be read: ${String(e)}`);
        moderators = null;
      }
    }
    if (moderators?.has(minter)) {
      kept.set(memberId, record);
      continue;
    }
    console.error(
      `[STATE] ACCUSATION: the nickname record of member ${memberId.slice(0, 8)} was minted by ${minter.slice(0, 8) || 'nobody'}, who is ${moderators ? 'no current moderator' : 'not known to be a moderator'} and not that member resetting: not applied`
    );
  }
  return kept;
}
