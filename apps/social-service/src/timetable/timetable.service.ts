import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { Repository } from 'typeorm';
import { mapWithConcurrency } from '../common/map-with-concurrency';
import {
  SecretBoxOpenError,
  SecretBoxUnavailableError,
  isSecretBoxConfigured,
  openSecret,
  sealSecret,
} from '../common/secret-box';
import { PrivateAddressError, assertHostIsPublic } from '../common/ssrf-guard';
import { TimetableLink } from './entities/timetable-link.entity';
import { TimetableSettings } from './entities/timetable-settings.entity';
import { IcsFetchError, type IcsFetchFailure, fetchIcs } from './ics-fetch';
import { IcsUrlError, maskIcsUrl, normalizeIcsUrl } from './ics-url';

/** The purpose string of the link envelope's key. */
export const TIMETABLE_SEAL_PURPOSE = 'timetable-link';
/**
 * The link envelope's OWN secret (owner, 2026-12-18): independent of the Lydia and live keys, so
 * rotating one never touches the others. 32+ characters; the deploy render refuses below that.
 */
export const TIMETABLE_SECRET_ENV = 'TIMETABLE_KEY_ENCRYPTION_SECRET';
/** Links one account may hold. */
export const MAX_LINKS_PER_USER = 8;
/**
 * The files one `feeds` answer may relay, in total (UTF-8 bytes of the raw text). A school year is a
 * few hundred KB per link, so 2 MiB holds eight ordinary links; it also bounds the JSON: with no
 * C0 control byte left in a file (the fetch refuses them), a character costs at most two bytes
 * once escaped, so the answer stays under 4 MiB whatever the links hold. A link that would cross
 * the line is answered `too_large`, links taken in their order so the answer is deterministic.
 */
export const MAX_RELAY_BYTES = 2 * 1024 * 1024;
/** Links read at once for one opening. */
const READ_CONCURRENCY = 3;
const MAX_NAME = 60;
const COLOR_SHAPE = /^#[0-9a-f]{6}$/i;

/** Error codes the client renders through Paraglide. */
export const TIMETABLE_CODES = {
  UNAVAILABLE: 'TIMETABLE_UNAVAILABLE',
  BODY: 'TIMETABLE_BODY_INVALID',
  NAME: 'TIMETABLE_NAME_INVALID',
  COLOR: 'TIMETABLE_COLOR_INVALID',
  URL: 'TIMETABLE_URL_INVALID',
  URL_REFUSED: 'TIMETABLE_URL_REFUSED',
  TOO_MANY: 'TIMETABLE_TOO_MANY_LINKS',
  OFF: 'TIMETABLE_OFF',
  NOT_FOUND: 'TIMETABLE_LINK_NOT_FOUND',
} as const;

/** One link as the client may see it: the link itself is never in it. */
export interface LinkView {
  id: string;
  name: string;
  color: string;
  hidden: boolean;
  /** `https://host/...`: enough to recognise a link, not to use it. */
  maskedUrl: string;
}

export interface TimetableState {
  enabled: boolean;
  links: LinkView[];
}

/**
 * One link's relayed file: the raw ICS text when `status` is `ok`, never more. THE SERVER DOES NOT
 * PARSE IT (lead, 2026-12-18): the device does, for the window it shows, so a hostile file costs the
 * shared service a bounded fetch and nothing else.
 */
export interface LinkFeed {
  linkId: string;
  status: 'ok' | IcsFetchFailure | 'unavailable';
  ics: string | null;
}

export interface TimetableFeeds {
  links: LinkFeed[];
}

/**
 * THE PERSONAL TIMETABLE (owner decisions of 2026-12-18, docs/wiki/timetable.md).
 *
 * Switch and links live on the account (encrypted links, `common/secret-box.ts`, under their own
 * secret). A read fetches the user's links on demand and relays the raw files: NOTHING of
 * a read is stored (no cache, no table), so the next opening reads again. Charter principles 1
 * (the link and the lessons are the person's) and 3 (nothing kept about them) are why.
 */
@Injectable()
export class TimetableService {
  private readonly logger = new Logger(TimetableService.name);

  constructor(
    @InjectRepository(TimetableSettings) private readonly settings: Repository<TimetableSettings>,
    @InjectRepository(TimetableLink) private readonly links: Repository<TimetableLink>
  ) {}

  /** The switch and the links, as the client may see them. */
  async state(userId: string): Promise<TimetableState> {
    this.logger.debug(`[TIMETABLE] state`);
    const [row, links] = await Promise.all([
      this.settings.findOne({ where: { userId } }),
      this.links.find({ where: { userId }, order: { position: 'ASC', createdAt: 'ASC' } }),
    ]);
    return { enabled: row?.enabled ?? false, links: links.map((l) => this.view(l)) };
  }

  /** Switches the section on or off; idempotent. */
  async setEnabled(userId: string, body: unknown): Promise<TimetableState> {
    const enabled = (body as { enabled?: unknown } | null)?.enabled;
    if (typeof enabled !== 'boolean') {
      this.logger.warn('[TIMETABLE] setEnabled refused: enabled is not a boolean');
      throw new BadRequestException({ code: TIMETABLE_CODES.BODY, message: 'enabled required' });
    }
    this.logger.log(`[TIMETABLE] switch ${enabled ? 'on' : 'off'}`);
    await this.settings.upsert({ userId, enabled }, ['userId']);
    return this.state(userId);
  }

  /** Adds a link after the checks that need no network read, sealed at rest. */
  async addLink(userId: string, body: unknown): Promise<TimetableState> {
    const input = (body ?? {}) as { name?: unknown; url?: unknown; color?: unknown };
    const name = this.cleanName(input.name);
    const color = this.cleanColor(input.color);
    const url = await this.cleanUrl(input.url);
    if (!isSecretBoxConfigured(TIMETABLE_SECRET_ENV)) {
      this.logger.error('[TIMETABLE] link refused: the encryption secret is not configured');
      throw new ServiceUnavailableException({
        code: TIMETABLE_CODES.UNAVAILABLE,
        message: 'timetable links cannot be stored',
      });
    }
    const existing = await this.links.find({ where: { userId } });
    if (existing.some((row) => this.open(userId, row) === url.toString())) {
      // The same link twice would double the outbound reads for nothing: adding it again is a no-op.
      this.logger.log(`[TIMETABLE] link already held, nothing added (${maskIcsUrl(url)})`);
      return this.state(userId);
    }
    const count = existing.length;
    if (count >= MAX_LINKS_PER_USER) {
      this.logger.warn('[TIMETABLE] link refused: too many links');
      throw new BadRequestException({ code: TIMETABLE_CODES.TOO_MANY, message: 'too many links' });
    }
    const id = randomUUID();
    const sealedUrl = sealSecret(
      TIMETABLE_SEAL_PURPOSE,
      this.context(userId, id),
      url.toString(),
      TIMETABLE_SECRET_ENV
    );
    await this.links.insert({ id, userId, name, color, sealedUrl, hidden: false, position: count });
    this.logger.log(`[TIMETABLE] link added ${id} (${maskIcsUrl(url)})`);
    return this.state(userId);
  }

  /** Renames, recolours, hides or shows one link. The link itself cannot be changed: remove and add. */
  async updateLink(userId: string, id: string, body: unknown): Promise<TimetableState> {
    const input = (body ?? {}) as { name?: unknown; color?: unknown; hidden?: unknown };
    const patch: Partial<TimetableLink> = {};
    if (input.name !== undefined) patch.name = this.cleanName(input.name);
    if (input.color !== undefined) patch.color = this.cleanColor(input.color);
    if (input.hidden !== undefined) {
      if (typeof input.hidden !== 'boolean') {
        throw new BadRequestException({
          code: TIMETABLE_CODES.BODY,
          message: 'hidden is a boolean',
        });
      }
      patch.hidden = input.hidden;
    }
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException({ code: TIMETABLE_CODES.BODY, message: 'nothing to change' });
    }
    const result = await this.links.update({ id, userId }, patch);
    if (!result.affected) {
      this.logger.warn(`[TIMETABLE] update of unknown link ${id}`);
      throw new NotFoundException({ code: TIMETABLE_CODES.NOT_FOUND, message: 'no such link' });
    }
    this.logger.log(`[TIMETABLE] link updated ${id}: ${Object.keys(patch).join(',')}`);
    return this.state(userId);
  }

  /** Removes one link; idempotent. */
  async removeLink(userId: string, id: string): Promise<TimetableState> {
    const result = await this.links.delete({ id, userId });
    this.logger.log(`[TIMETABLE] link removed ${id} (${result.affected ?? 0} row)`);
    return this.state(userId);
  }

  /**
   * "Tester": reads one link, saved (`id`) or pasted (`url`), and says whether it answered with a
   * calendar and how many VEVENT blocks it holds (counted, never parsed). Stores nothing.
   */
  async test(
    userId: string,
    body: unknown
  ): Promise<{ status: LinkFeed['status']; eventCount: number }> {
    const input = (body ?? {}) as { id?: unknown; url?: unknown };
    await this.requireEnabled(userId, 'test');
    let rawUrl: string;
    if (typeof input.id === 'string') {
      const link = await this.links.findOne({ where: { id: input.id, userId } });
      if (!link)
        throw new NotFoundException({ code: TIMETABLE_CODES.NOT_FOUND, message: 'no such link' });
      const opened = this.open(userId, link);
      if (opened === null) return { status: 'unavailable', eventCount: 0 };
      rawUrl = opened;
    } else {
      rawUrl = (await this.cleanUrl(input.url)).toString();
    }
    const read = await this.readOne('test', userId, rawUrl);
    return {
      status: read.status,
      eventCount: read.ics === null ? 0 : countEvents(read.ics),
    };
  }

  /**
   * The raw file of every link of the account that is shown, relayed. Read at every call, kept
   * nowhere: this method holds no cache and the controller answers `no-store`. A link that fails is
   * a status in its own entry, so one bad link never hides the others. A section that is switched
   * off reads nothing, and a HIDDEN link is not read at all (the client would drop it anyway, and
   * the read would cost the school's host for nothing). The answer is bounded in total by
   * {@link MAX_RELAY_BYTES}.
   */
  async feeds(userId: string): Promise<TimetableFeeds> {
    await this.requireEnabled(userId, 'feeds');
    const all = await this.links.find({ where: { userId }, order: { position: 'ASC' } });
    const links = all.filter((link) => !link.hidden);
    this.logger.log(
      `[TIMETABLE] read ${links.length} link(s) (${all.length - links.length} hidden)`
    );
    const reads = await mapWithConcurrency(links, READ_CONCURRENCY, async (link) => {
      const opened = this.open(userId, link);
      if (opened === null) return { linkId: link.id, status: 'unavailable', ics: null } as LinkFeed;
      const read = await this.readOne(link.id, userId, opened);
      return { ...read, linkId: link.id };
    });
    let relayed = 0;
    const bounded = reads.map((read): LinkFeed => {
      if (read.ics === null) return read;
      const size = Buffer.byteLength(read.ics, 'utf8');
      if (relayed + size > MAX_RELAY_BYTES) {
        this.logger.warn(`[TIMETABLE] ${read.linkId}: over the relay budget, not relayed`);
        return { linkId: read.linkId, status: 'too_large', ics: null };
      }
      relayed += size;
      return read;
    });
    return { links: bounded };
  }

  /** Refuses (403) an account whose section is off: nothing may be read for it. */
  private async requireEnabled(userId: string, what: string): Promise<void> {
    const row = await this.settings.findOne({ where: { userId } });
    if (row?.enabled !== true) {
      this.logger.warn(`[TIMETABLE] ${what} refused: the section is off for this account`);
      throw new ForbiddenException({ code: TIMETABLE_CODES.OFF, message: 'section is off' });
    }
  }

  /** Fetches one link; a failure is a status, never a throw. */
  private async readOne(
    label: string,
    userId: string,
    rawUrl: string
  ): Promise<Omit<LinkFeed, 'linkId'>> {
    try {
      return { status: 'ok', ics: await fetchIcs(rawUrl, { userId }) };
    } catch (err) {
      if (err instanceof IcsFetchError) {
        // `fetchIcs` already logged the cause with the link masked.
        return { status: err.kind, ics: null };
      }
      this.logger.error(`[TIMETABLE] ${label}: unexpected failure ${(err as Error)?.name}`);
      return { status: 'unreachable', ics: null };
    }
  }

  /** The plaintext link of a row, or null (and an accusing log) when it does not open. */
  private open(userId: string, link: TimetableLink): string | null {
    try {
      return openSecret(
        TIMETABLE_SEAL_PURPOSE,
        this.context(userId, link.id),
        link.sealedUrl,
        TIMETABLE_SECRET_ENV
      );
    } catch (err) {
      if (err instanceof SecretBoxUnavailableError || err instanceof SecretBoxOpenError) {
        this.logger.error(`[TIMETABLE] link ${link.id} does not open: ${err.name}`);
        return null;
      }
      throw err;
    }
  }

  private view(link: TimetableLink): LinkView {
    let maskedUrl = 'invalid-link';
    const plain = this.open(link.userId, link);
    if (plain !== null) maskedUrl = maskIcsUrl(plain);
    return { id: link.id, name: link.name, color: link.color, hidden: link.hidden, maskedUrl };
  }

  private context(userId: string, id: string): string {
    return `timetable:${userId}:${id}`;
  }

  private cleanName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name.length === 0 || name.length > MAX_NAME) {
      throw new BadRequestException({
        code: TIMETABLE_CODES.NAME,
        message: 'name 1-60 characters',
      });
    }
    return name;
  }

  private cleanColor(raw: unknown): string {
    if (typeof raw !== 'string' || !COLOR_SHAPE.test(raw)) {
      throw new BadRequestException({ code: TIMETABLE_CODES.COLOR, message: 'color #rrggbb' });
    }
    return raw.toLowerCase();
  }

  /** The https URL, structurally valid and resolving to public addresses only. */
  private async cleanUrl(raw: unknown): Promise<URL> {
    if (typeof raw !== 'string') {
      throw new BadRequestException({ code: TIMETABLE_CODES.URL, message: 'link required' });
    }
    let url: URL;
    try {
      url = normalizeIcsUrl(raw);
    } catch (err) {
      const problem = err instanceof IcsUrlError ? err.problem : 'invalid';
      this.logger.warn(`[TIMETABLE] link refused: ${problem}`);
      throw new BadRequestException({ code: TIMETABLE_CODES.URL, message: `link ${problem}` });
    }
    try {
      await assertHostIsPublic(url.hostname);
    } catch (err) {
      // ONE answer for "resolves to a private address" and "does not resolve": a different one would
      // tell any user which internal names exist. The log (never shown) keeps the two apart.
      const why = err instanceof PrivateAddressError ? 'private address' : 'did not resolve';
      this.logger.warn(`[TIMETABLE] link refused: ${why} (${maskIcsUrl(url)})`);
      throw new HttpException(
        { code: TIMETABLE_CODES.URL_REFUSED, message: 'address refused' },
        HttpStatus.UNPROCESSABLE_ENTITY
      );
    }
    return url;
  }
}

/** The number of VEVENT blocks in a file: a linear scan, no parsing, bounded by the file cap. */
export function countEvents(ics: string): number {
  let count = 0;
  let at = ics.indexOf('BEGIN:VEVENT');
  while (at !== -1) {
    count += 1;
    at = ics.indexOf('BEGIN:VEVENT', at + 12);
  }
  return count;
}
