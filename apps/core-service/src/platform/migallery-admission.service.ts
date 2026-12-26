import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { AuthSession } from '../auth/entities/auth-session.entity';
import { alumniGateAdmits, parisToday } from '../auth/handoff/alumni-access';
import { MiconnectReaderClient } from '../auth/handoff/miconnect-reader.client';
import type { AlumniFacts } from '../auth/handoff/alumni-access';
import { User } from '../users/entities/user.entity';

/** The MiConnect application slug of the photo gallery. */
export const MIGALLERY_APPLICATION = 'migallery';

/** The most accounts the cache holds; the oldest entry goes first. Eligible accounts are few. */
export const ADMISSION_CACHE_MAX = 5000;

/** What MiConnect holds that decides the gallery's door, read once per cache key. */
interface CachedFacts {
  /** The durable state the facts were read under; a different key means the entry is void. */
  key: string;
  facts: Omit<AlumniFacts, 'linked'>;
}

/**
 * WHETHER MIGALLERY LETS A PERSON IN, as the profile-photo invite needs it (backlog "the first
 * connection of an alumnus", D42-D43): the invite opens MiGallery, so it must not be offered to a
 * person the gallery refuses at its door. Answers `true` (admitted), `false` (REFUSED - the one case
 * the invite is hidden for) or `null` (could not be known: the invite is shown, NO guess from the
 * promo alone).
 *
 * ONE RULE, ONE IMPLEMENTATION: the verdict is `alumniGateAdmits`, the function the handoff mint
 * runs, over the facts `MiconnectReaderClient.findAccount` reads, and only when MiConnect still
 * binds the gate in its recognised shape (`gateBindings`) - otherwise the rule is not this one and
 * the answer is `null`.
 *
 * THE CACHE IS KEYED BY DURABLE STATE, NEVER A CLOCK. What is cached is the person's FACTS (cursus,
 * posts, the cotisant read, groups), not the verdict, so the verdict is recomputed against today's
 * Paris date at every call: a free window that closes, or a cotisant read that goes out of its year,
 * changes the answer with no expiry to tune. An entry is void when the key changes: the account's
 * synced profile columns (cursus, posts, Alumni link - rewritten at every sign-in and by the daily
 * profile sync) or the creation instant of its newest session (a sign-in is what writes the Alumni
 * cotisant read at MiConnect). What this cannot see: a group added at MiConnect, or a cotisant read
 * written, with no sign-in since - the answer is then late by at most that person's next sign-in,
 * and the cost of being late is one invite hidden or shown, never a locked door (MiGallery itself
 * decides who enters).
 */
@Injectable()
export class MigalleryAdmissionService {
  private readonly logger = new Logger(MigalleryAdmissionService.name);
  private readonly cache = new Map<string, CachedFacts>();

  /** The instant "today" is read from, in Paris - replaced by a spec. */
  now: () => Date = () => new Date();

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(AuthSession) private readonly sessions: Repository<AuthSession>,
    private readonly reader: MiconnectReaderClient
  ) {}

  /** `true` admitted, `false` refused, `null` unknown (see the class comment). Never throws. */
  async admits(userId: string): Promise<boolean | null> {
    this.logger.debug(`[MIGALLERY_ADMISSION] asked for ${userId.slice(0, 8)}`);
    try {
      const user = await this.users.findOne({
        where: { id: userId },
        select: { id: true, miconnectUuid: true, cursus: true, posts: true, alumniLinked: true },
      });
      const uuid = user?.miconnectUuid ?? null;
      if (!user || !uuid) {
        this.logger.warn(
          `[MIGALLERY_ADMISSION] ${userId.slice(0, 8)} has no MiConnect uuid - admission unknown, invite shown`
        );
        return null;
      }
      const key = await this.keyOf(user);
      const cached = this.cache.get(userId);
      if (cached && cached.key === key) {
        this.logger.debug(`[MIGALLERY_ADMISSION] ${userId.slice(0, 8)}: facts from the cache`);
        return this.decide(userId, cached.facts);
      }
      const facts = await this.readFacts(userId, uuid);
      if (!facts) return null;
      this.remember(userId, { key, facts });
      return this.decide(userId, facts);
    } catch (e) {
      // ACCUSING: the facts could not be read, so the invite is shown on no evidence.
      this.logger.error(
        `[MIGALLERY_ADMISSION] ${userId.slice(0, 8)}: MiConnect facts unreadable - invite shown: ${e instanceof Error ? e.message : String(e)}`
      );
      return null;
    }
  }

  /** The durable key: the synced profile columns and the newest session's creation instant. */
  private async keyOf(user: User): Promise<string> {
    const newest = await this.sessions
      .createQueryBuilder('s')
      .select('MAX(s."createdAt")', 'at')
      .where('s."userId" = :id', { id: user.id })
      .getRawOne<{ at: Date | string | null }>();
    const at = newest?.at ? new Date(newest.at).toISOString() : 'none';
    return JSON.stringify([user.cursus ?? [], user.posts ?? [], user.alumniLinked ?? null, at]);
  }

  /** Reads the account's facts and checks the gate is still the recognised one; null otherwise. */
  private async readFacts(
    userId: string,
    uuid: string
  ): Promise<Omit<AlumniFacts, 'linked'> | null> {
    const [account, access] = await Promise.all([
      this.reader.findAccount(uuid),
      this.reader.applicationAccess(MIGALLERY_APPLICATION),
    ]);
    if (!account || account.uid !== userId) {
      this.logger.error(
        `[MIGALLERY_ADMISSION] ${userId.slice(0, 8)}: the MiConnect account is ${account ? 'another account' : 'unknown'} - invite shown`
      );
      return null;
    }
    if (access.gateBindings === 0) {
      this.logger.warn(
        `[MIGALLERY_ADMISSION] ${MIGALLERY_APPLICATION} binds no recognised Alumni gate (bindings=${access.enabledBindings} flow_bindings=${access.flowBindings}) - this side cannot say who is refused, invite shown`
      );
      return null;
    }
    return account.facts;
  }

  /** The verdict on today's Paris date, from facts. */
  private decide(userId: string, facts: Omit<AlumniFacts, 'linked'>): boolean {
    const today = parisToday(this.now());
    const admitted = alumniGateAdmits({ ...facts, linked: false }, MIGALLERY_APPLICATION, today);
    this.logger.debug(
      `[MIGALLERY_ADMISSION] ${userId.slice(0, 8)}: ${admitted ? 'admitted' : 'REFUSED by the gallery'} on ${today}`
    );
    return admitted;
  }

  private remember(userId: string, entry: CachedFacts): void {
    this.cache.delete(userId);
    this.cache.set(userId, entry);
    if (this.cache.size > ADMISSION_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}
