import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { getApps } from 'firebase-admin/app';
import { SendResponse, getMessaging } from 'firebase-admin/messaging';
import { Repository } from 'typeorm';
import { PushToken } from '../entities/push-token.entity';
import { describeFcmFailure, fcmErrorCode, isTerminalPushTokenError } from '../utils/fcm-errors';
import { cutDeviceId } from '../utils/log-repeat';
import {
  MAIL_CHECK_SEND_CHUNK,
  MAIL_CHECK_TICK_MS,
  MAIL_CHECK_SLOTS_PER_ROUND,
  MailCheckDestination,
  MailCheckSlot,
  buildMailCheckMessage,
  claimMailCheckSlot,
  findMailCheckDestinations,
  mailCheckSlotOf,
  readMailMode,
} from '../utils/mail-check';
import {
  PUSH_DELIVERY_RECORDER,
  PushDeliveryTally,
  pushFailureCode,
} from '../utils/push-delivery-records';

/** What one slot did - returned for the spec, and printed as the slot's one line. */
export interface MailCheckRoundReport {
  round: number;
  /** The slot's index in its round: the devices whose `mailCheckSlotOf` is this were woken. */
  slot: number;
  /** The subscribed iPhones of THIS slot (about a tenth of them, by device id). */
  subscribed: number;
  sent: number;
  failed: number;
  pruned: number;
}

/**
 * THE iPHONE'S PERIODIC MAIL-CHECK PUSH (owner, 2026-11-29; `utils/mail-check.ts` for the why,
 * docs/wiki/mail-client-transport.md "As built - lot 4c" for the whole path).
 *
 * Every replica ticks every {@link MAIL_CHECK_TICK_MS}; a tick CLAIMS the current ten-second SLOT in
 * the database ({@link claimMailCheckSlot}) and only the claimant sends it - so the replicas of a
 * deploy's overlap never send one slot twice, and a restart inside a slot does not send it again.
 * A slot wakes only the iPhones whose device id hashes to it ({@link mailCheckSlotOf}): each one ONCE
 * per round, and never all of them in the same second (they dial the school's mail server from one
 * shared address, `utils/mail-check.ts`). With the mail switched off server-side (`platform_config.mail_mode`),
 * a claimed slot sends nothing.
 *
 * Each of those iPhones gets ONE silent push carrying only `type: mail_check`. A refusal is logged
 * PER DEVICE, except our own misconfiguration (credentials refused: every device fails alike), which
 * is ONE error line per slot with its count; a refusal proving the token gone (`Unregistered` - FCM's
 * `registration-token-not-registered`, or an invalid token) deletes the registration row, exactly as
 * every other push path does, and the subscription goes with it. The slot's counts go to
 * `push_delivery_daily` (kind `mail_check`) and to ONE line per slot, at DEBUG unless something failed
 * - never a line per device sent.
 */
@Injectable()
export class MailCheckPushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailCheckPushService.name);
  private interval: ReturnType<typeof setInterval> | null = null;
  /** The tick in flight: a tick never overlaps the previous one in this process. */
  private ticking: Promise<MailCheckRoundReport | null> | null = null;
  /** The mail mode last acted on, so a change is said once rather than every slot. */
  private lastMode: string | null = null;
  /** Whether the missing Firebase was said by this process. */
  private noFirebaseSaid = false;
  /** The ahead stored slot last accused, so one value is said once, not at every tick. */
  private aheadSaid: number | null = null;

  constructor(
    @InjectRepository(PushToken)
    private readonly pushTokenRepo: Repository<PushToken>
  ) {}

  onModuleInit(): void {
    this.interval = setInterval(() => {
      void this.tick();
    }, MAIL_CHECK_TICK_MS);
    // Never the reason a process stays alive (a test runner, a draining shutdown).
    this.interval.unref();
    this.logger.log(
      `[MAIL_CHECK] scheduler started - each slot claimed once, ${MAIL_CHECK_SLOTS_PER_ROUND} slots a round`
    );
  }

  onModuleDestroy(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  /**
   * One tick: claims the current slot if no replica has, and sends it. Never throws - a failure is
   * logged at ERROR and a later tick tries the next slot. A tick that finds the previous one still
   * running skips, and says so: a slot that outlives a tick is a fact to read, not to hide.
   */
  async tick(): Promise<MailCheckRoundReport | null> {
    if (this.ticking) {
      this.logger.warn(
        '[MAIL_CHECK] the previous slot is still sending - this tick claims nothing'
      );
      return null;
    }
    this.ticking = this.runTick()
      .catch((e: unknown) => {
        this.logger.error(`[MAIL_CHECK] slot FAILED - nothing more sent this slot: ${String(e)}`);
        return null;
      })
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async runTick(): Promise<MailCheckRoundReport | null> {
    // Before the claim: an estate with no Firebase (a local stack) sends no push of any kind, said
    // at boot by `AppController` - and here once, never every slot.
    if (getApps().length === 0) {
      if (!this.noFirebaseSaid) {
        this.noFirebaseSaid = true;
        this.logger.warn('[MAIL_CHECK] Firebase is not initialised - no slot is claimed or sent');
      }
      return null;
    }
    const manager = this.pushTokenRepo.manager;
    const claim = await claimMailCheckSlot(manager);
    if (claim.kind === 'ahead') {
      // No ordinary path writes a slot ahead of the clock, and it blocks every claim until the clock
      // passes it: an ERROR, said once per stored value.
      if (this.aheadSaid !== claim.stored) {
        this.aheadSaid = claim.stored;
        this.logger.error(
          `[MAIL_CHECK] the stored slot ${claim.stored} is AHEAD of the current ${claim.current} - ` +
            `no slot is claimed until the database clock passes it (a clock moved back, or the slot length changed)`
        );
      }
      return null;
    }
    if (claim.kind === 'taken') return null;
    const slot = claim.slot;
    const mode = await readMailMode(manager, this.logger);
    if (mode !== this.lastMode) {
      this.logger.log(
        `[MAIL_CHECK] mail_mode=${mode} - iPhones are ${mode === 'on' ? '' : 'not '}woken`
      );
      this.lastMode = mode;
    }
    if (mode !== 'on') return null;
    return this.sendSlot(slot);
  }

  /**
   * Sends `claimed` to the subscribed iPhones it holds ({@link mailCheckSlotOf}),
   * {@link MAIL_CHECK_SEND_CHUNK} per FCM call, and handles ONE answer per token: a device that fails
   * never costs the others their check.
   */
  private async sendSlot(claimed: MailCheckSlot): Promise<MailCheckRoundReport> {
    const { round } = claimed;
    const destinations = (await findMailCheckDestinations(this.pushTokenRepo.manager)).filter(
      (pt) => mailCheckSlotOf(pt.deviceId) === claimed.index
    );
    const report: MailCheckRoundReport = {
      round,
      slot: claimed.index,
      subscribed: destinations.length,
      sent: 0,
      failed: 0,
      pruned: 0,
    };
    const tally = new PushDeliveryTally('mail_check');
    const traceId = `mail-check-${round}-${claimed.index}`;
    /** Our own misconfiguration codes met in this slot, by code: said ONCE below, never per device. */
    const ours = new Map<string, number>();
    const now = Date.now() / 1000;
    try {
      for (let start = 0; start < destinations.length; start += MAIL_CHECK_SEND_CHUNK) {
        const chunk = destinations.slice(start, start + MAIL_CHECK_SEND_CHUNK);
        for (const pt of chunk) tally.attempted(pt);
        let answers: SendResponse[];
        try {
          answers = (
            await getMessaging().sendEach(chunk.map((pt) => buildMailCheckMessage(pt.token, now)))
          ).responses;
        } catch (e) {
          // The CALL was refused (transport, credentials): no device got an answer of its own, so
          // none is pruned - one line for the chunk, a failure counted per device.
          this.logger.warn(
            `[MAIL_CHECK] round=${round} FCM batch of ${chunk.length} refused: ${describeFcmFailure(e).text}`
          );
          for (const pt of chunk) tally.failed(pt, pushFailureCode(e));
          report.failed += chunk.length;
          continue;
        }
        for (const [index, pt] of chunk.entries()) {
          await this.settle(pt, answers[index], round, tally, report, ours);
        }
      }
    } finally {
      PUSH_DELIVERY_RECORDER.record(this.pushTokenRepo.manager, tally, traceId);
    }
    for (const [code, count] of ours) {
      this.logger.error(
        `[MAIL_CHECK] round=${round} slot=${claimed.index} FCM refused OUR credentials for ${count} ` +
          `device(s) code=${code} - Canari's Firebase/APNs configuration, not the devices' tokens`
      );
    }
    // A slot is ten seconds: its line is DEBUG unless something failed or was pruned - six lines a
    // minute saying "all sent" would be noise. The day's counts are in `push_delivery_daily`.
    const line =
      `[MAIL_CHECK] round=${round} slot=${claimed.index} subscribed=${report.subscribed} sent=${report.sent} ` +
      `failed=${report.failed} pruned=${report.pruned}`;
    // A prune follows a failure, so a slot that pruned is already at WARN.
    if (report.failed > 0) this.logger.warn(line);
    else this.logger.debug(line);
    return report;
  }

  /**
   * One device's answer: counted, and a refusal logged PER DEVICE (pruned when it proves the token
   * gone) - except our own misconfiguration, counted into `ours` for the slot's one line.
   */
  private async settle(
    pt: MailCheckDestination,
    answer: SendResponse,
    round: number,
    tally: PushDeliveryTally,
    report: MailCheckRoundReport,
    ours: Map<string, number>
  ): Promise<void> {
    if (answer.success) {
      tally.accepted(pt);
      report.sent++;
      return;
    }
    const e = answer.error;
    report.failed++;
    tally.failed(pt, pushFailureCode(e));
    const failure = describeFcmFailure(e);
    if (isTerminalPushTokenError(e)) {
      // A gone token is an expected outcome: `prune` logs it ONCE, so no failure line precedes it.
    } else if (failure.level === 'error') {
      // OUR credentials refused: every device of the slot fails alike, so ONE line says it with the
      // count (sendSlot) - a line per device would repeat the same accusation.
      const code = fcmErrorCode(e) ?? 'none';
      ours.set(code, (ours.get(code) ?? 0) + 1);
    } else {
      this.logger.warn(
        `[MAIL_CHECK] round=${round} FCM failed user=${pt.userId} device=${cutDeviceId(pt.deviceId)} ${failure.text}`
      );
    }
    if (isTerminalPushTokenError(e)) {
      await this.prune(pt, round);
      tally.pruned(pt);
      report.pruned++;
    }
  }

  /**
   * Deletes a registration the provider called gone - the subscription goes with its row. Logged;
   * a delete that fails is an ERROR and the next round meets the same refusal and tries again.
   */
  private async prune(pt: MailCheckDestination, round: number) {
    try {
      // By id AND token: an iPhone re-registering during the round keeps its row id under a NEW
      // token, which the refusal of the old one must not delete.
      await this.pushTokenRepo.delete({ id: pt.id, token: pt.token });
      this.logger.log(
        `[MAIL_CHECK] round=${round} token gone (expected) - registration and subscription deleted user=${pt.userId} device=${cutDeviceId(pt.deviceId)}`
      );
    } catch (e) {
      this.logger.error(
        `[MAIL_CHECK] round=${round} the gone token's registration was NOT deleted user=${pt.userId} device=${cutDeviceId(pt.deviceId)}: ${String(e)}`
      );
    }
  }
}
