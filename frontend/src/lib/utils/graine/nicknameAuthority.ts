/**
 * WHO MAY HAVE WRITTEN A SEALED NICKNAME RECORD, checked by the reader (sealed nicknames, N4
 * preparation, decided 2027-01-01 by the lead during the owner's absence, reversible; amended the same
 * day after the deep review).
 *
 * The server refuses a write the rule forbids (`mayWriteCommunityNickname`: a moderator any record, the
 * member named only a reset), but the reader trusts the session's endorsement only, so a writer who
 * holds no grant could name people through a lying server. Before the plaintext stops being served
 * (N4) the device therefore judges each record by its ENDORSED SENDER (the session's `senderId`, the
 * account the signature binds - never the server's clear `minterUserId` column, and the erased marker
 * skips nothing: an erased account's session still names who it was):
 *  - the sender is the MEMBER the record names and the record is a RESET: applied, whatever the roster;
 *  - the roster is UNKNOWN (never read, or unreadable): nothing else is applied THIS READ, said at
 *    WARN (a transport failure, not an accusation), and the next read retries - no timer. On the
 *    signal path (a HELD roster, below) an unknown roster is not judged at all but routed to a
 *    list-level read;
 *  - the sender is a CURRENT MODERATOR (`channel.moderate`, or `channel.manage` or `workspace.manage`,
 *    which subsume it - the server's own list): applied;
 *  - the sender is NO LONGER A MEMBER of the community (it left, or was erased): the record STANDS,
 *    said at info with that reason. An honest write of a moderator who has since left is not a lie,
 *    and a departed account cannot write again;
 *  - the sender is a CURRENT MEMBER with no grant, not resetting themselves: refused, said at WARN
 *    (the reader cannot tell a demoted moderator from a member who never held a grant).
 *
 * THE HELD ROSTER NEVER DECIDES (signal path, `held: true`): a record it cannot approve as a
 * moderator's is neither refused nor let stand nor merged as absent: the member is reported through
 * `onStale` and ONE coalesced list-level read (the only path that fetches a roster) judges it for
 * good. That covers an unknown roster, a writer the roster does not list and one it lists without a
 * grant.
 *
 * WEAKER THAN A ROLES HISTORY, AND ACCEPTED: the roster is read from the community detail answer
 * served NOW (the sealed roles record carries labels, never grants), not as it stood at the record's
 * revision. So (1) a moderator DEMOTED but still a member has that earlier honest record refused (the
 * member shows no nickname until a current moderator or the member rewrites it: a name is lost,
 * never forged); (2) a server lying about roles can make its chosen account look like a moderator,
 * which it can already do today by serving the plaintext. A roles history is the answer if either
 * cost shows.
 *
 * COST: the roster is fetched once per LIST-level read of a community's nicknames (opening its
 * member list, the panel), never per signalled write; a write's signal path reads the held roster
 * and one member's record ({@link authorizeOpenedNicknames} with no fetch). EXCEPTION: a signalled
 * record the held roster cannot approve takes one list-level read, with its roster fetch.
 */

import { channelService } from '$lib/services/ChannelService';
import type { CommunityRoster } from './communityRoster';
import type { OpenedNickname, OpenedNicknames } from './openedNicknames';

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
 * Reads a community's roster (its members, and who holds a moderation grant) from its detail answer.
 * It does NOT hold it: the list read that asked holds it only once that read is still current. Null when the answer could not be read (said at warn): unknown, never empty.
 */
export async function readCommunityRoster(workspaceId: string): Promise<CommunityRoster | null> {
  console.debug(`[STATE] reading the roster of community ${workspaceId.slice(0, 8)}`);
  try {
    const detail = await channelService.getWorkspaceDetailById(workspaceId);
    const granting = new Set(
      (detail.roles ?? [])
        .filter((r) =>
          (r.permissions ?? []).some((p) =>
            (MODERATION_GRANTING_PERMISSIONS as readonly string[]).includes(p)
          )
        )
        .map((r) => r.id)
    );
    const moderators = new Set<string>();
    const members = new Set<string>();
    for (const m of detail.members ?? []) {
      const user = m.userId.trim().toLowerCase();
      members.add(user);
      if ((m.roleIds ?? []).some((id) => granting.has(id))) moderators.add(user);
    }
    const roster = { moderators, members };
    return roster;
  } catch (e) {
    console.warn(
      `[STATE] the roster of community ${workspaceId.slice(0, 8)} could not be read, nickname records another person wrote are not applied this read: ${String(e)}`
    );
    return null;
  }
}

/**
 * Keeps the opened records whose endorsed sender MAY have written them (the file comment), and drops
 * the others, and those naming a member the list does not name (no identity: nothing to check or show
 * them against). `getRoster` is called at most once, and only when a record needs it; it returns the
 * HELD roster on the signal path (no fetch) and a fresh read on a list-level read. Never throws; a
 * dropped record leaves the plaintext naming the member.
 *
 * `held` says the roster may be STALE (the signal path): a "current member, no grant" verdict reached
 * against it is not final, since the writer may have been promoted after the roster was read. Such a
 * record is not applied and not said to be wrong; `onStale` hears its member so the caller can take
 * ONE list-level read and judge again against the fresh roster. Against a fresh roster the same
 * verdict is a WARN, not an error: the reader cannot tell a demoted moderator from a member who never
 * held a grant, and the first wrote honestly.
 */
export async function authorizeOpenedNicknames(
  workspaceId: string,
  opened: OpenedNicknames,
  identities: readonly NicknameIdentity[],
  getRoster: () => Promise<CommunityRoster | null | undefined>,
  options: { held?: boolean; onStale?: (memberId: string) => void } = {}
): Promise<OpenedNicknames> {
  console.debug(
    `[STATE] checking who wrote the ${opened.size} nickname record(s) of community ${workspaceId.slice(0, 8)}`
  );
  const userOf = new Map<string, string>();
  for (const i of identities) {
    if (i.memberId) userOf.set(i.memberId.toLowerCase(), i.userId.trim().toLowerCase());
  }
  let roster: CommunityRoster | null | undefined;
  let rosterAsked = false;
  const kept = new Map<string, OpenedNickname>();
  for (const [memberId, record] of opened) {
    const target = userOf.get(memberId);
    const sender = (record.minterUserId ?? '').trim().toLowerCase();
    if (!target) {
      console.debug(
        `[STATE] nickname record of member ${memberId.slice(0, 8)}: the list names no such member, not applied`
      );
      continue;
    }
    if (sender && sender === target && record.isReset === true) {
      kept.set(memberId, record);
      continue;
    }
    if (!rosterAsked) {
      rosterAsked = true;
      try {
        roster = await getRoster();
      } catch (e) {
        console.warn(`[STATE] the roster could not be read: ${String(e)}`);
        roster = null;
      }
    }
    if (!roster) {
      if (options.held) {
        // Not final: the roster was never read here, and only a list-level read fetches one. Said as
        // stale so the caller takes that read and merges NOTHING (a null merge would erase a record).
        console.info(
          `[STATE] nickname record of member ${memberId.slice(0, 8)}: no roster is held, judged by a list-level read`
        );
        options.onStale?.(memberId);
        continue;
      }
      console.warn(
        `[STATE] nickname record of member ${memberId.slice(0, 8)}: the community roster is unknown, not applied this read`
      );
      continue;
    }
    if (sender && roster.moderators.has(sender)) {
      kept.set(memberId, record);
    } else if (options.held) {
      // A HELD roster is stale-prone in both directions: a writer it does not list may have joined
      // (and been promoted) since, one it lists without a grant may have been promoted.
      console.info(
        `[STATE] nickname record of member ${memberId.slice(0, 8)}: not decided against the roster this device holds, which may be stale: judged again against a fresh one`
      );
      options.onStale?.(memberId);
    } else if (sender && !roster.members.has(sender)) {
      console.info(
        `[STATE] nickname record of member ${memberId.slice(0, 8)}: its writer is no longer a member of the community, the record stands`
      );
      kept.set(memberId, record);
    } else {
      console.warn(
        `[STATE] the nickname record of member ${memberId.slice(0, 8)} was written by ${sender.slice(0, 8)}, a member holding no moderation grant now (demoted or never granted: not told apart) and not that member resetting: not applied`
      );
    }
  }
  return kept;
}
