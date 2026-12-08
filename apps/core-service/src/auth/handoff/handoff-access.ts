import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { applicationGateAdmits, alumniLinkStep, parisToday } from './alumni-access';
import { ECOSYSTEM_SITES } from './handoff-sites';
import {
  CONSENT_VERSION,
  MiconnectReadError,
  MiconnectReaderClient,
  OPEN_FLOW_AUTHENTICATION,
  type MiconnectApplicationAccess,
} from './miconnect-reader.client';

/** Injection token of the access gate, so a test hands the mint a gate of its own. */
export const HANDOFF_ACCESS = Symbol('HANDOFF_ACCESS');

/**
 * Why a mint was refused at MiConnect's door - the class each refusal is logged with.
 *
 * `denied` kinds are MiConnect's (or the account's) answer: the person may not enter by OIDC either.
 * `unavailable` kinds mean the question could not be asked: the mint FAILS CLOSED, never open.
 */
export const HandoffAccessClass = {
  /** The Canari account holds no MiConnect uuid yet (not re-signed-in since WP3). */
  notLinked: 'not_linked',
  /** MiConnect knows no user with that uuid. */
  unknownAccount: 'unknown_miconnect_user',
  /** The MiConnect account is deactivated. */
  inactive: 'inactive',
  /** The uuid on the Canari account names a MiConnect user whose `uid` is not this account's id. */
  identityMismatch: 'identity_mismatch',
  /**
   * A policy is bound on the target application, on its provider's authentication or authorization
   * flow, or on a stage of them: only MiConnect could evaluate it, and it cannot be asked (section 9).
   */
  policyBound: 'policy_bound',
  /**
   * The mint passes through MiConnect's terms-of-use flow, whose two bindings the person's own
   * answer settles, and they have not accepted the current text: an OIDC sign-in would stop them on
   * the terms page, so a handoff must not skip it.
   */
  termsNotAccepted: 'terms_not_accepted',
  /**
   * The authorization flow's Alumni link step (D44) would BLOCK this person: their earliest cursus
   * is past 1 February P+2 (and the 2027-02-01 grace) and no Alumni connection exists. An OIDC
   * sign-in shows them the link page, so a handoff must not skip it (alumni-access.ts).
   */
  alumniLinkRequired: 'alumni_link_required',
  /**
   * MiGallery or Le Cercle's Alumni gate (D42-D43) would refuse this person: past their free
   * window, with no post, no cotisant read this year and no `acces-<app>` group; or Sky's cursus
   * gate (WP5): no ICM cursus and not in `acces-sky` (alumni-access.ts).
   */
  alumniCotisantRequired: 'alumni_cotisant_required',
  /** The authorization flow asks more than a signed-in user (e.g. `require_superuser`). */
  flowRestricted: 'flow_restricted',
  /** The tenant's `core_default_app_access` is false: an unbound application lets nobody in. */
  defaultAccessOff: 'default_access_off',
  /** No reader token or MiConnect URL on this estate. */
  notConfigured: 'miconnect_not_configured',
  /** MiConnect gave no answer. */
  unreachable: 'miconnect_unreachable',
  /** MiConnect answered with a status the read did not expect (a lost permission, a 5xx). */
  refused: 'miconnect_refused',
} as const;

export type HandoffAccessClassCode = (typeof HandoffAccessClass)[keyof typeof HandoffAccessClass];

const UNAVAILABLE: ReadonlySet<HandoffAccessClassCode> = new Set([
  HandoffAccessClass.notConfigured,
  HandoffAccessClass.unreachable,
  HandoffAccessClass.refused,
]);

/** A refused mint at MiConnect's door, typed by its class. */
export class HandoffAccessRefused extends Error {
  constructor(
    readonly accessClass: HandoffAccessClassCode,
    readonly detail: string
  ) {
    super(`handoff access ${accessClass}: ${detail}`);
    this.name = 'HandoffAccessRefused';
  }

  /** True when the question could not be asked, false when MiConnect's answer was no. */
  get unavailable(): boolean {
    return UNAVAILABLE.has(this.accessClass);
  }
}

/** What the mint asks before it signs anything. */
export interface HandoffAccess {
  /** Resolves when MiConnect would let `userId` into `application`; throws {@link HandoffAccessRefused} otherwise. */
  assertMayEnter(userId: string, application: string): Promise<void>;
}

/**
 * F3-BOUND - MICONNECT STILL DECIDES WHO ENTERS A SITE CANARI SIGNS SOMEONE INTO (decided
 * 2026-11-11 by the lead under the owner's delegation; design section 9,
 * docs/wiki/backlog.d/sign-in-handoff-to-the-ecosystem-sites-and-migallery-notifications.md).
 *
 * authentik 2026.8's `check_access?for_user` honours `for_user` for a superuser only, so this reads
 * the INPUTS of its answer with a read-only account and answers exactly when they settle it: the
 * account is active, the application has no enabled policy binding, and `core_default_app_access`
 * is true (or unset - its default is true, `authentik/core/apps.py`). A bound application is
 * REFUSED (`policy_bound`), never evaluated here - EXCEPT bindings recognised by an ALLOWLIST, by
 * the names of their policy, stage, group and application (miconnect-reader.client.ts):
 *   - the terms-of-use flow's two bindings, answered from the person's `cgu_version`
 *     (`terms_not_accepted` when it is not the current text);
 *   - the Alumni link step on the same flow (D44): its reminder is skippable and never stops a
 *     mint; its block is answered by alumni-access.ts (`alumni_link_required`);
 *   - the Alumni gate of MiGallery and Le Cercle (D42-D43) and Sky's `cursus-icm` gate (WP5),
 *     answered by alumni-access.ts
 *     (`alumni_cotisant_required`).
 * Each of those re-derives a rule MiConnect also applies, from ONE contract both run
 * (libs/contracts/alumni-access.json, and the consent version's five places). Copying any OTHER
 * policy's logic into Canari is what F2 was rejected for. Every MiConnect failure refuses too - a
 * transport failure is not an answer, and the mint never falls back to minting.
 *
 * At boot it also says, once per handoff application, whether a binding has appeared - the one
 * change that silently turns a site's handoff off ({@link onApplicationBootstrap}).
 */
@Injectable()
export class MiconnectHandoffAccess implements HandoffAccess, OnApplicationBootstrap {
  private readonly logger = new Logger('HandoffAccess');

  /** The instant "today" is read from, in Paris - replaced by a spec, never asserted against. */
  now: () => Date = () => new Date();

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly reader: MiconnectReaderClient
  ) {}

  async assertMayEnter(userId: string, application: string): Promise<void> {
    const user = await this.users.findOne({
      where: { id: userId },
      select: { id: true, miconnectUuid: true },
    });
    const uuid = user?.miconnectUuid ?? null;
    if (!uuid) {
      throw new HandoffAccessRefused(
        HandoffAccessClass.notLinked,
        'no MiConnect uuid on the account'
      );
    }
    try {
      const [account, access] = await Promise.all([
        this.reader.findAccount(uuid),
        this.reader.applicationAccess(application),
      ]);
      if (!account) {
        throw new HandoffAccessRefused(
          HandoffAccessClass.unknownAccount,
          `uuid ${uuid.slice(0, 8)}`
        );
      }
      // The uuid link is trusted only when it leads back to THIS account: authentik's `uid` is the
      // OIDC `sub` Canari keyed the account by.
      if (account.uid !== userId) {
        throw new HandoffAccessRefused(HandoffAccessClass.identityMismatch, `pk ${account.pk}`);
      }
      if (!account.isActive) {
        throw new HandoffAccessRefused(HandoffAccessClass.inactive, `pk ${account.pk}`);
      }
      const closed = closedBy(access);
      if (closed) {
        throw new HandoffAccessRefused(closed, `app=${application} ${describe(access)}`);
      }
      const today = parisToday(this.now());
      // The allowlisted bindings, in the order an OIDC sign-in meets them: the application's gate
      // (checked before the authorization flow starts), then the terms, then the link step.
      if (
        access.gateBindings > 0 &&
        !applicationGateAdmits({ ...account.facts, linked: false }, application, today)
      ) {
        throw new HandoffAccessRefused(
          HandoffAccessClass.alumniCotisantRequired,
          `app=${application} pk ${account.pk} on ${today}`
        );
      }
      if (access.consentBindings > 0 && account.cguVersion !== CONSENT_VERSION) {
        throw new HandoffAccessRefused(
          HandoffAccessClass.termsNotAccepted,
          `app=${application} pk ${account.pk} accepted ${account.cguVersion ?? 'nothing'}, the text is ${CONSENT_VERSION}`
        );
      }
      // The link is read only when it can change the answer: the block would hold without one.
      if (
        access.linkRequiredBindings > 0 &&
        alumniLinkStep({ ...account.facts, linked: false }, today) === 'required' &&
        !(await this.reader.alumniLinked(account.pk))
      ) {
        throw new HandoffAccessRefused(
          HandoffAccessClass.alumniLinkRequired,
          `app=${application} pk ${account.pk} on ${today}`
        );
      }
    } catch (e) {
      if (e instanceof MiconnectReadError) {
        const accessClass =
          e.failure === 'not_configured'
            ? HandoffAccessClass.notConfigured
            : e.failure === 'unreachable'
              ? HandoffAccessClass.unreachable
              : HandoffAccessClass.refused;
        throw new HandoffAccessRefused(accessClass, e.detail);
      }
      throw e;
    }
  }

  /**
   * THE WATCH: the handoff of a site turns OFF in silence the day MiConnect gains a policy binding
   * on its application. So each boot (every deploy) reads the three applications and says, at warn,
   * any that is bound - and at log that the others may mint. Not awaited: a slow MiConnect must not
   * hold the boot, and every outcome is logged.
   */
  onApplicationBootstrap(): void {
    void this.reportBindings();
  }

  /** Reads and logs each handoff application's access inputs. Never throws. */
  async reportBindings(): Promise<void> {
    if (!this.reader.config()) {
      this.logger.log(
        '[HANDOFF_ACCESS] MICONNECT_READER_TOKEN is unset - every handoff mint on this estate is refused miconnect_not_configured'
      );
      return;
    }
    for (const site of ECOSYSTEM_SITES) {
      if (!site.miconnectApplication) continue;
      try {
        const access = await this.reader.applicationAccess(site.miconnectApplication);
        const closed = closedBy(access);
        if (closed) {
          this.logger.warn(
            `[HANDOFF_ACCESS] site=${site.id} app=${site.miconnectApplication} ${describe(access)} ` +
              `- every handoff to it is REFUSED ${closed} until MiConnect can answer check_access for a non-superuser (design section 9)`
          );
        } else {
          this.logger.log(
            `[HANDOFF_ACCESS] site=${site.id} app=${site.miconnectApplication} ${describe(access)} ` +
              `- an active account may be handed off${allowlistedConditions(access)} ` +
              '(allowlisted bindings are recognised by the NAMES of their policy, stage and group, not by the policy content, which this account cannot read; ' +
              'not read: what a stage itself decides from a user, e.g. a group check inside an expression stage)'
          );
        }
      } catch (e) {
        this.logger.error(
          `[HANDOFF_ACCESS] site=${site.id} app=${site.miconnectApplication} could not be read: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    }
  }
}

/** The class that closes an application to the handoff, or null when its inputs settle it open. */
function closedBy(access: MiconnectApplicationAccess): HandoffAccessClassCode | null {
  if (access.enabledBindings > 0 || access.flowBindings > 0) return HandoffAccessClass.policyBound;
  if (!OPEN_FLOW_AUTHENTICATION.has(access.authorizationFlowAuthentication)) {
    return HandoffAccessClass.flowRestricted;
  }
  if (access.defaultAccessFlag === false) return HandoffAccessClass.defaultAccessOff;
  return null;
}

/** What the allowlisted bindings ask of a person, as the boot line says it (empty when none). */
function allowlistedConditions(access: MiconnectApplicationAccess): string {
  const asks: string[] = [];
  if (access.gateBindings > 0)
    asks.push('passes the application gate (Alumni window, post, cotisant, ICM cursus or group)');
  if (access.consentBindings > 0) asks.push(`accepted the MiConnect terms ${CONSENT_VERSION}`);
  if (access.linkRequiredBindings > 0) asks.push('is not held by the Alumni link step');
  return asks.length > 0 ? ` when it ${asks.join(', ')}` : '';
}

/** The inputs, as a log line names them. */
function describe(access: MiconnectApplicationAccess): string {
  return (
    `bindings=${access.enabledBindings} gate_bindings=${access.gateBindings} flow_bindings=${access.flowBindings} ` +
    `consent_bindings=${access.consentBindings} link_bindings=${access.linkReminderBindings}+${access.linkRequiredBindings} ` +
    `flow_auth=${access.authorizationFlowAuthentication} default_access=${access.defaultAccessFlag ?? 'unset'}`
  );
}
