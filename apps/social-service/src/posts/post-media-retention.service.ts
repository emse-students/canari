import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from './entities/post.entity';
import { applyMediaRetentionClass } from '../internal/media-retention-class';
import {
  deleteNeverCitedMedia,
  claimReelMedia,
  refusedMediaOf,
  purgeReelMedia,
  type ReelPurgeOutcome,
  type ReelPurgeReason,
} from '../internal/reel-media';
import { postAreaRefusal } from '../common/post-refusal-codes';

/**
 * Keeps the media service's retention class in step with what the feed actually references.
 *
 * The media service holds ciphertext and an index of `{createdAt, lastAccessAt, ownerId}`. It
 * cannot tell a post photo from a chat photo, so it deletes anything nobody has opened for the
 * idle window - and on 2026-09-23 that had already taken 22 of the feed's 44 media while all 43
 * illustrated posts remained, each rendering an "expired" box for ever. A post is a permanent row;
 * an idle window is the wrong question to ask of its body.
 *
 * This service owns the other half of that fact. The client marks a post upload `archive` as it
 * happens; social-service marks what was uploaded BEFORE the class existed, and releases what a
 * deleted post no longer cites.
 *
 * **Every call here is best-effort and says so in the log.** A failed classify means an object
 * keeps the ordinary idle window and the next boot re-applies it; a failed release means an object
 * is kept longer than it needs to be. Neither is worth failing a user's delete over, and neither
 * is allowed to pass silently - a swallowed branch in a best-effort path leaves nothing else.
 */
@Injectable()
export class PostMediaRetentionService implements OnModuleInit {
  private readonly logger = new Logger(PostMediaRetentionService.name);

  constructor(
    private readonly httpService: HttpService,
    @InjectRepository(Post) private readonly postRepo: Repository<Post>
  ) {}

  /**
   * Re-applies `archive` to every media the feed still references, once per boot.
   *
   * It exists for two states no upload-time flag can cover: objects stored before the class did,
   * and an index rebuilt after a loss - `media_metadata.json` is a FILE, and `download()` silently
   * re-creates a missing entry with `createdAt = now` and no class at all. Running it at every
   * boot rather than once is deliberate: it is idempotent, it costs one query, and a repair that
   * only ever ran in a migration is a repair that is not there the day it is needed.
   */
  async onModuleInit(): Promise<void> {
    // EACH PASS IS A REPAIR, NEVER A PRECONDITION OF SERVING, so neither may take the process down.
    //
    // The deploy STARTS the containers and only THEN applies the migrations
    // (`infrastructure/deploy/deploy-environment.sh`). On the deploy that ships migration 069 these
    // queries therefore ran against a database with no `kind` / `expiresAt` column yet; the rejection
    // left `onModuleInit`, the process exited 1, and the deploy - for which `Restarting` is fatal - failed
    // on dev (`v1.0.1-alpha.2`, 2026-10-02) and would have failed production the same way. The restart
    // policy had it healthy again within seconds, but the deploy had already read the loop.
    //
    // So a failure is said at ERROR level, naming the pass, and the next boot repeats it. Nothing is
    // lost by waiting: a pass only re-applies what an index loss could have dropped.
    for (const [name, pass] of [
      ['archive', () => this.backfillArchive()],
      ['reel', () => this.backfillReels()],
    ] as const) {
      try {
        await pass();
      } catch (err) {
        this.logger.error(
          `Media retention backfill (${name} pass) FAILED at boot and is skipped until the next boot - ` +
            `if a migration is still being applied this is expected once: ${
              err instanceof Error ? err.message : String(err)
            }`
        );
      }
    }
  }

  /** The `archive` pass. A reel's own blob is NOT in it - see `referencedMediaIds`. */
  private async backfillArchive(): Promise<void> {
    const ids = await this.referencedMediaIds();
    if (ids.length === 0) {
      this.logger.log('Media retention backfill: the feed references no media');
      return;
    }
    const changed = await applyMediaRetentionClass(this.httpService, this.logger, ids, 'archive');
    // The two outcomes are worth distinguishing: 0 is the steady state, anything else means the
    // index had lost a classification and this is the repair that put it back.
    this.logger.log(
      changed === null
        ? `Media retention backfill FAILED for ${ids.length} referenced object(s) - they keep the idle window until the next boot`
        : `Media retention backfill: ${ids.length} referenced object(s), ${changed} newly classified`
    );
  }

  /**
   * Re-applies `reel` to every LIVE reel's own blob, once per boot, each claimed for its author.
   *
   * Same two states as the archive pass (an index rebuilt after a loss; a blob uploaded under
   * another class), and one more reason it exists: it is what makes the `archive` pass safe to run
   * at all - that pass would otherwise have flipped a reel's blob to `archive`.
   * Per author, because the claim is an ownership proof; best-effort and LOUD, and a failing author
   * never skips the next.
   */
  private async backfillReels(): Promise<void> {
    const rows: Array<{ authorId: string; mediaId: string | null }> = await this.postRepo.query(`
      SELECT p."authorId" AS "authorId", m->>'mediaId' AS "mediaId"
        FROM posts p, jsonb_array_elements(p.images) m
       WHERE p.kind = 'reel'
         AND p."expiresAt" > NOW()
         AND jsonb_typeof(p.images) = 'array'
    `);
    const byAuthor = new Map<string, string[]>();
    for (const row of rows) {
      if (typeof row.mediaId !== 'string') continue;
      byAuthor.set(row.authorId, [...(byAuthor.get(row.authorId) ?? []), row.mediaId]);
    }
    if (byAuthor.size === 0) return;
    let refused = 0;
    let failed = 0;
    for (const [authorId, mediaIds] of byAuthor) {
      try {
        refused += (await claimReelMedia(this.httpService, mediaIds, authorId)).refused.length;
      } catch (err) {
        failed += mediaIds.length;
        this.logger.warn(
          `Reel backfill: claim failed for ${mediaIds.length} object(s) of one author: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
    this.logger.log(
      `Reel backfill: ${rows.length} live reel blob(s), ${refused} refused, ${failed} not reached`
    );
  }

  /**
   * Proves that every picture a COMMENT or a POST cites is the writer's own upload, or throws.
   *
   * Ids are not secrets (every reader of a post sees its media ids) and what a citing row's delete
   * does to a blob (`release`: the idle clock, then the sweep) is destructive, so a writer who cites
   * SOMEBODY ELSE'S blob would be able to get it deleted from under its real owner by deleting
   * their own row. A refused id (not theirs, unknown, purged, stored before ownership was recorded)
   * is a `400`; the media service being unreachable is a `503` - never stored on trust.
   */
  async assertOwnMedia(writerId: string, mediaIds: string[], what: 'comment' | 'post') {
    if (mediaIds.length === 0) return;
    let refused: string[];
    try {
      refused = await refusedMediaOf(this.httpService, mediaIds, writerId);
    } catch (e) {
      this.logger.warn(
        `[MEDIA-OWNER] ${what} media could not be verified for ${writerId.slice(0, 8)}: ${
          e instanceof Error ? e.message : String(e)
        }`
      );
      throw new ServiceUnavailableException(
        postAreaRefusal(
          'PICTURE_UNVERIFIABLE',
          `The ${what}'s picture could not be verified, try again`
        )
      );
    }
    if (refused.length > 0) {
      this.logger.warn(
        `[MEDIA-OWNER] ${what} by ${writerId.slice(0, 8)} refused: ${refused.length} of ${mediaIds.length} cited object(s) are not theirs`
      );
      throw new BadRequestException(
        postAreaRefusal(
          'PICTURE_NOT_OWN_UPLOAD',
          `a ${what}'s pictures must be files you uploaded yourself`
        )
      );
    }
  }

  /**
   * Claims a reel's blob for its author, or throws.
   *
   * @returns the refused ids - a blob the author did not upload, or that no longer exists: the
   *   caller answers `400` - and among them the `expired` ones, the author's own pending upload past
   *   its window. Transport failures propagate so the caller answers `503` - a reel is never stored
   *   on trust.
   */
  async claimReelFor(
    authorId: string,
    mediaIds: string[]
  ): Promise<{ refused: string[]; expired: string[] }> {
    const { refused, expired } = await claimReelMedia(this.httpService, mediaIds, authorId);
    return { refused, expired };
  }

  /**
   * Ends a reel's blobs now - the comments' too, each under its own uploader - for `reason`, and
   * reports whether ALL of them are done with (`deleted`/`absent`, or `released`: the post's hold
   * went and a conversation's chat hold keeps the file, reels-in-chat 15.3), or left alone as not the
   * named owner's (`refused`, terminal), or still there (`failed`, retry).
   *
   * Throws on a transport failure. See `purgeReelMedia`.
   */
  async purgeReelBlobs(
    items: Array<{ mediaId: string; ownerId: string }>,
    reason: ReelPurgeReason
  ): Promise<Record<string, ReelPurgeOutcome>> {
    if (items.length === 0) return Object.create(null) as Record<string, ReelPurgeOutcome>;
    this.logger.debug(`[REEL] purging ${items.length} blob(s), reason ${reason}`);
    return purgeReelMedia(this.httpService, items, reason);
  }

  /**
   * Re-classes the media of posts that outlive their author's account - posts published as an
   * association - as `association`, the class media-service's erasure keeps.
   *
   * NOT best-effort, unlike everything else here: the account erasure calls it BEFORE its media
   * part may run, and an object left in its old class would be deleted under a post that stays. So
   * a failure THROWS, the erasure attempt fails, and the queue retries.
   */
  async keepForAssociation(mediaIds: string[]): Promise<void> {
    if (mediaIds.length === 0) return;
    const changed = await applyMediaRetentionClass(
      this.httpService,
      this.logger,
      mediaIds,
      'association'
    );
    if (changed === null) {
      throw new Error(`association media could not be re-classed (${mediaIds.length} object(s))`);
    }
    this.logger.log(
      `[ERASURE] ${mediaIds.length} association post media kept (${changed} changed)`
    );
  }

  /** Marks media as archived, so the idle sweep never takes them. */
  async classify(mediaIds: string[]): Promise<void> {
    if (mediaIds.length > 0) {
      await applyMediaRetentionClass(this.httpService, this.logger, mediaIds, 'archive');
    }
  }

  /**
   * THE PUBLISH QUEUE'S DELETE, server side: deletes the media a withdrawn post uploaded, under
   * `ownerId` as their uploader, EXCEPT any id a live post, comment or salon message (a shared reel,
   * `channel_messages.reelMediaId`) cites. The client cannot be
   * trusted with that check (an uploader's `archive` objects include the media of posts already
   * published, an association's among them - review of #3061), and media-service cannot make it,
   * so it is made here, where the rows are. Cited ids are left alone and logged.
   *
   * Throws on a transport failure: the withdrawal answers 5xx and the queue asks again; every step
   * is idempotent (an object already gone answers `absent`).
   *
   * @returns how many were deleted, already gone, kept because a row cites them, or refused - and
   *   `notTaken`, the uncited ids media-service did not answer `deleted` or `absent` for (refused, or
   *   missing from its answer): still stored, so a caller that held them back must release them.
   */
  async deleteWithdrawnMedia(
    ownerId: string,
    mediaIds: string[]
  ): Promise<{
    deleted: number;
    absent: number;
    cited: number;
    refused: number;
    notTaken: string[];
  }> {
    const counts = { deleted: 0, absent: 0, cited: 0, refused: 0, notTaken: [] as string[] };
    const ids = [...new Set(mediaIds)];
    if (ids.length === 0) return counts;
    const rows: Array<{ mediaId: string | null }> = await this.postRepo.query(
      `
      SELECT m->>'mediaId' AS "mediaId"
        FROM posts p, jsonb_array_elements(p.images) m
       WHERE jsonb_typeof(p.images) = 'array'
         AND m->>'mediaId' = ANY($1::text[])
      UNION
      SELECT c->'media'->>'mediaId' AS "mediaId"
        FROM posts p, jsonb_array_elements(p.comments) c
       WHERE jsonb_typeof(p.comments) = 'array'
         AND jsonb_typeof(c->'media') = 'object'
         AND c->'media'->>'mediaId' = ANY($1::text[])
      UNION
      -- A reel shared into a salon cites its file from the message row (migration 122).
      SELECT cm."reelMediaId"::text AS "mediaId"
        FROM channel_messages cm
       WHERE cm."reelMediaId"::text = ANY($1::text[])
      `,
      [ids]
    );
    const cited = new Set(rows.map((row) => row.mediaId));
    const free = ids.filter((id) => !cited.has(id));
    counts.cited = ids.length - free.length;
    if (counts.cited > 0) {
      this.logger.warn(
        `[POST-WITHDRAW] ${counts.cited} media a live row cites left alone (named by a withdrawal)`
      );
    }
    if (free.length === 0) return counts;
    const results = await deleteNeverCitedMedia(
      this.httpService,
      free.map((mediaId) => ({ mediaId, ownerId }))
    );
    for (const id of free) {
      const outcome = results[id];
      if (outcome === 'deleted') counts.deleted += 1;
      else if (outcome === 'absent') counts.absent += 1;
      else {
        counts.refused += 1;
        counts.notTaken.push(id);
      }
    }
    return counts;
  }

  /**
   * Moves media onto the idle window (`ephemeral`), so the sweep reclaims them in its own time.
   *
   * Deliberately not an immediate delete. An edit that merely removes an image reaches here too,
   * and the honest answer to "this row no longer cites it" is the idle clock rather than destroying
   * the object on the spot. It names `ephemeral` explicitly because the sweep is an allowlist: an
   * object with no class is one it never takes.
   */
  async release(mediaIds: string[]): Promise<void> {
    if (mediaIds.length > 0) {
      await applyMediaRetentionClass(this.httpService, this.logger, mediaIds, 'ephemeral');
    }
  }

  /**
   * Every media id the feed currently points at: a post's own attachments and its comments'.
   *
   * Read in SQL rather than by loading posts, because this runs at boot on the whole table and the
   * bodies are the largest column in it.
   */
  private async referencedMediaIds(): Promise<string[]> {
    const rows: Array<{ mediaId: string | null }> = await this.postRepo.query(`
      SELECT m->>'mediaId' AS "mediaId"
        FROM posts p, jsonb_array_elements(p.images) m
       WHERE jsonb_typeof(p.images) = 'array'
         -- A reel's blob is class 'reel', claimed for its author; archiving it here would flip it.
         AND p.kind <> 'reel'
      UNION
      SELECT c->'media'->>'mediaId' AS "mediaId"
        FROM posts p, jsonb_array_elements(p.comments) c
       WHERE jsonb_typeof(p.comments) = 'array'
         AND jsonb_typeof(c->'media') = 'object'
    `);
    return rows.map((row) => row.mediaId).filter((id): id is string => typeof id === 'string');
  }
}

/** Media ids a post's own attachment list cites. Tolerates the legacy `images` shapes. */
export function postMediaIds(post: Pick<Post, 'media'>): string[] {
  const media = Array.isArray(post.media) ? post.media : [];
  return media
    .map((entry) => (entry as { mediaId?: unknown } | null)?.mediaId)
    .filter((id): id is string => typeof id === 'string');
}

/**
 * Media ids a post's comments cite.
 *
 * A comment carries ONE media as an object, where a post carries an array - the two shapes differ
 * and reading a comment's with the post's accessor silently finds nothing.
 */
export function commentMediaIds(comments: unknown): string[] {
  if (!Array.isArray(comments)) return [];
  return comments
    .map((comment) => (comment as { media?: { mediaId?: unknown } } | null)?.media?.mediaId)
    .filter((id): id is string => typeof id === 'string');
}

/**
 * Every media a post's comments cite, with the member who uploaded it.
 *
 * The owner is the comment's `userId`: it is the only attribution a comment row carries, and the
 * media service deletes only an object whose recorded uploader matches - which is what stops a
 * comment that merely CITES somebody else's blob from getting it deleted with the reel.
 */
export function commentMediaOwners(comments: unknown): Array<{ mediaId: string; ownerId: string }> {
  if (!Array.isArray(comments)) return [];
  const out: Array<{ mediaId: string; ownerId: string }> = [];
  for (const comment of comments) {
    const c = comment as { userId?: unknown; media?: { mediaId?: unknown } } | null;
    const mediaId = c?.media?.mediaId;
    if (typeof mediaId === 'string' && typeof c?.userId === 'string') {
      out.push({ mediaId, ownerId: c.userId });
    }
  }
  return out;
}
