import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { acceptedFollowSql } from '../follows/follow-status';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { liveVisibleToUserSql } from '../spaces/reader-spaces';
import { isLiveEnabled } from './live-enabled.guard';
import { short } from './live-log';

/** Short form of an id for a log line. */

/**
 * Who is told that a live started (decision L10, widened for associations by the owner on
 * 2026-11-07, docs/wiki/engagement.md decision 1):
 * - a MEMBER's live: their ACCEPTED followers (`user_follows`; a pending request is not a follow,
 *   WP-F1) who can SEE it - since WP-F5 every accepted follower, whatever their space;
 * - an ASSOCIATION's live: EVERYONE who can see it, exactly as an association's post is announced to
 *   everyone who sees it (`announceRecipientsSql(false)`) - not only `association_follows`. At
 *   most one per association per 6 hours, and none for an archived association: both are decided
 *   before this query, in segment 0's claim (`LivesService.confirm`, WP-1b), and an archived
 *   association cannot start a live at all (`LIVE_ASSOCIATION_ARCHIVED`).
 *
 * ONE PREDICATE DECIDES WHO SEES, in both cases: `liveVisibleToUserSql`, the rule of a post by the
 * same author or association (its association branch is `associationVisibleToUserSql`, the same
 * fragment the post rule ANDs in). Only the CANDIDATES differ - the followers, or every account -
 * so the two audiences cannot drift from what `LivesService.assertMayWatch` lets in. Both then drop
 * the broadcaster, either side of a block with the broadcaster, and a viewer the broadcaster already
 * removed: a push never points at a live its reader would get a 404 or a 403 for. Read grants never
 * notify (the PLAIN predicate, as for a post's announcement).
 *
 * The reader's bell (`account_bells`, engagement WP-3) is NOT read here: it reduces the PUSH and is
 * applied by `PostNotificationsService`, the one place that pushes (`BELL_PUSH_KINDS`). The reader's own
 * category switch ("posts") is applied by chat-delivery, from the push's `contentKey`.
 *
 * Parameters: `$1` the broadcaster, `$2` the live (an association live carries its association on
 * the row, which the predicate reads).
 */
export function liveAudienceSql(
  asAssociation: boolean,
  opts: { readGrants?: boolean } = {}
): string {
  // The candidates: an association's live is offered to every account, and the visibility term
  // below keeps those it reaches - the way an entity post's announcement scans `users`.
  const candidates = asAssociation
    ? `SELECT u.id FROM users u`
    : `SELECT f."followerUserId" AS id FROM user_follows f
         WHERE f."followedUserId" = $1 AND ${acceptedFollowSql('f')}`;
  // The visibility predicate is the PLAIN one (no read grant), as for a post's announcement: a named
  // reader is never notified for their perimeter.
  return `SELECT DISTINCT fw.id FROM (${candidates}) fw
    JOIN users fw_user ON fw_user.id = fw.id
    JOIN lives fw_live ON fw_live.id = $2
    WHERE fw.id <> $1
      AND ${liveVisibleToUserSql('fw_live', 'fw_user', opts.readGrants ? { readGrants: true } : {})}
      AND NOT EXISTS (SELECT 1 FROM user_blocks b
                       WHERE (b."blockerId" = $1 AND b."blockedId" = fw.id)
                          OR (b."blockerId" = fw.id AND b."blockedId" = $1))
      AND NOT EXISTS (SELECT 1 FROM live_removed_viewers r
                       WHERE r."liveId" = $2 AND r."viewerId" = fw.id)`;
}

/**
 * Who may SEE a live in `GET /api/lives` (the feed card), which is wider than who is PUSHED: every
 * account the watch rule admits - a member's live reaches whoever shares a space with the author,
 * read grants included, not only the accepted followers - minus the blocks and the removed viewers.
 * The one predicate of the list (`liveVisibleToViewerSql`) over every account, so the content-free
 * `live.list.changed` frame (`live-list-signal.ts`) cannot name a different audience than the list.
 * Parameters as {@link liveAudienceSql}: `$1` the broadcaster, `$2` the live.
 */
export function liveListAudienceSql(): string {
  return liveAudienceSql(true, { readGrants: true });
}

/** What a claimed live needs to be announced. */
export interface ClaimedLive {
  broadcasterId: string;
  associationId: string | null;
}

/**
 * "X est en live": ONE push per live - to a member's accepted followers, or to everyone who sees an
 * association's live (WP-L7, decisions L5 and L10; docs/wiki/services/lives.md, docs/wiki/engagement.md).
 *
 * WHEN: at the first STORED segment, not at `POST /api/lives`. A live row alone has nothing to
 * watch - a start the client abandons (camera refused, the app killed, the broadcaster ending at
 * once) would ring every follower for a live that never showed a frame. The first confirmed segment
 * is the first moment a follower who taps finds something, so a live refused at its start, or ended
 * before its first segment, is never announced.
 *
 * IDEMPOTENCE IS `announcedAt` AND NOTHING ELSE - not a window, not a timer. The CLAIM is written by
 * `LivesService.confirm` IN THE SAME TRANSACTION, under the same row lock, as segment 0 itself
 * (`"announcedAt" IS NULL` is the condition), so "this live has a frame" and "this live is
 * claimed for its announcement" are one commit: no second writer can claim it, a reconnect continues
 * the same stamped row, and nothing needs a sweep to reconcile two paths. The send follows the
 * commit - the trade `PostAnnounceScheduler` documents: a crash between the two loses ONE
 * announcement, where the other order could repeat it.
 *
 * Nothing is sent unless `LIVE_ENABLED` is `true`, whoever calls (the ingest route that claims is
 * itself behind the same switch, and behind `lives_mode` too).
 *
 * In-app: NO bell row. A live is deleted when it ends (L3), so a row naming it would be a 404 for
 * ever after; the LIVE card at the top of the feed (L5, client-side, still owed) is its in-app face.
 */
@Injectable()
export class LiveAnnouncer {
  private readonly logger = new Logger(LiveAnnouncer.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly notifications: PostNotificationsService
  ) {}

  /**
   * Pushes a CLAIMED live's start to its audience (`liveAudienceSql`), and NEVER throws: a failure is
   * logged, and the live is not retried (its claim is committed). Returns how many accounts of its
   * audience were addressed, or `null` when nothing was sent (switched off, a failure, or a live
   * that already ended - see {@link send}).
   */
  async announce(liveId: string, live: ClaimedLive): Promise<number | null> {
    if (!isLiveEnabled()) {
      this.logger.debug(`[LIVE_ANNOUNCE] ${liveId} not announced: LIVE_ENABLED is off`);
      return null;
    }
    try {
      return await this.send(liveId, live);
    } catch (e) {
      // Per live, and loud: the claim is committed, so this live is never announced.
      this.logger.warn(
        `[LIVE_ANNOUNCE] ${liveId} NOT announced: ${e instanceof Error ? e.message : String(e)}`
      );
      return null;
    }
  }

  /**
   * Reads the live, its audience and the broadcaster's name, then hands the push to the one pipeline.
   *
   * ONLY AN OPEN LIVE IS ANNOUNCED, AND THE LIVE AND ITS AUDIENCE ARE READ FROM ONE SNAPSHOT. The
   * send follows segment 0's commit, so the live can end in between. ONE fact answers that: whether
   * the end had committed when this read (`"endedAt" IS NULL`) - not how far the end's purge got. A
   * live with no replay due is purged at its end, row deleted (`LivesService.purgeEnded`), and the
   * audience joins the live's row: read on its own, a row that had just gone answered ZERO
   * recipients, indistinguishable from a live nobody can see - a push to nobody, logged as an
   * announcement; and an ended live whose row was KEPT (a viewer still seated, a replay due) was
   * announced to everyone, a push opening `LIVE_ENDED`. One REPEATABLE READ transaction makes the
   * two reads agree: the live is open for both, or it ended and is NOT announced, said as such.
   * Nothing is locked or written, so the end never waits for an announcement.
   */
  private async send(liveId: string, live: ClaimedLive): Promise<number | null> {
    const asAssociation = live.associationId !== null;
    const read = await this.db.transaction('REPEATABLE READ', async (tx) => {
      // The title as it stands at the first stored segment (owner, 2026-11-07): read here rather
      // than carried by the claim, so the claim's transaction is unchanged. None is an empty body.
      const titled: { title: string | null }[] = await tx.query(
        `SELECT title FROM lives WHERE id = $1 AND "endedAt" IS NULL`,
        [liveId]
      );
      if (titled.length === 0) return null;
      const rows: { id: string }[] = await tx.query(liveAudienceSql(asAssociation), [
        live.broadcasterId,
        liveId,
      ]);
      return { title: titled[0].title ?? '', recipientIds: rows.map((r) => String(r.id)) };
    });
    if (!read) {
      // Not a failure: the broadcaster ended at once, so a push would open an ended live (or a 404
      // once it is purged). The claim stays (an association's slot included, taken with segment 0).
      this.logger.log(
        `[LIVE_ANNOUNCE] ${liveId} not announced: ended before its announcement was read`
      );
      return null;
    }
    const { title, recipientIds } = read;

    let actorName: string;
    let associationLogoMediaId: string | null = null;
    if (asAssociation) {
      const assos: { name: string | null; logoMediaId: string | null }[] = await this.db.query(
        `SELECT name, "logoMediaId" FROM associations WHERE id = $1`,
        [live.associationId]
      );
      actorName = String(assos[0]?.name ?? '');
      // Not a fallback into a generic sentence: an association with no name is a broken row (or one
      // deleted during the live), and announcing it as nobody would hide that.
      if (!actorName) throw new Error(`association ${live.associationId} has no name`);
      associationLogoMediaId = assos[0]?.logoMediaId ?? null;
    } else {
      // NOT `resolveActorName`, which falls back to the raw user id: a lock screen reading
      // "<64 hex> est en live" is a fault shown to every follower. An unnamed broadcaster is refused
      // here; a lookup that FAILED throws from `resolveDisplayName` itself, with its own cause. Either
      // way `announce` logs the one line, at warn, that says which.
      const name = await this.notifications.resolveDisplayName(live.broadcasterId);
      if (!name) throw new Error(`broadcaster ${short(live.broadcasterId)} has no display name`);
      actorName = name;
    }

    const addressed = await this.notifications.pushNotice({
      recipientIds,
      type: 'live_started',
      actorId: live.broadcasterId,
      actorName,
      text: title,
      ...(asAssociation ? { associationId: live.associationId as string } : {}),
      associationLogoMediaId,
      // The lives floor (a build below it answers every /lives call with a 404) is the push key's own
      // floor, written by `PushService.notifyContent` (`notification-client-floor.ts`).
      pushData: {
        liveId,
        ...(asAssociation ? { associationId: live.associationId as string } : {}),
      },
    });
    this.logger.log(
      // `followers=` names the AUDIENCE size for both kinds (an association live reaches everyone who
      // sees it); the field keeps its name because the harness (`srvlog.mjs`) reads it.
      `[LIVE_ANNOUNCE] ${liveId} by ${short(live.broadcasterId)} ` +
        `kind=${asAssociation ? 'association' : 'member'} followers=${addressed} titled=${title !== ''}`
    );
    return addressed;
  }
}
