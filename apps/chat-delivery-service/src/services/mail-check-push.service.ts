import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { getApps } from 'firebase-admin/app';
import { SendResponse, getMessaging } from 'firebase-admin/messaging';
import { Repository } from 'typeorm';
import { PushToken } from '../entities/push-token.entity';
import { describeFcmFailure, isTerminalPushTokenError } from '../utils/fcm-errors';
import { cutDeviceId } from '../utils/log-repeat';
import {
  MAIL_CHECK_SEND_CHUNK,
  MAIL_CHECK_TICK_MS,
  MailCheckDestination,
  buildMailCheckMessage,
  claimMailCheckRound,
  findMailCheckDestinations,
  readMailMode,
} from '../utils/mail-check';
import {
  PUSH_DELIVERY_RECORDER,
  PushDeliveryTally,
  pushFailureCode,
} from '../utils/push-delivery-records';

/** What one round did - returned for the spec, and printed as the round's one line. */
export interface MailCheckRoundReport {
  round: number;
  subscribed: number;
  sent: number;
  failed: number;
  pruned: number;
}

/**
 * THE iPHONE'S PERIODIC MAIL-CHECK PUSH (owner, 2026-11-29; `utils/mail-check.ts` for the why,
 * docs/wiki/mail-client-transport.md "As built - lot 4c" for the whole path).
 *
 * Every replica ticks every {@link MAIL_CHECK_TICK_MS}; a tick CLAIMS the current round in the
 * database ({@link claimMailCheckRound}) and only the claimant sends it - so the replicas of a deploy's
 * overlap never send one round twice, and a restart inside a round does not send it again. With the
 * mail switched off server-side (`platform_config.mail_mode`), a claimed round sends nothing.
 *
 * Each subscribed iPhone gets ONE silent push carrying only `type: mail_check`. A refusal is logged
 * PER DEVICE; a refusal proving the token gone (`Unregistered` - FCM's
 * `registration-token-not-registered`, or an invalid token) deletes the registration row, exactly as
 * every other push path does, and the subscription goes with it. The round's counts go to
 * `push_delivery_daily` (kind `mail_check`) and to ONE line per round - never a line per device sent,
 * which every ten minutes would be noise.
 */
@Injectable()
export class MailCheckPushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailCheckPushService.name);
  private interval: ReturnType<typeof setInterval> | null = null;
  /** The tick in flight: a tick never overlaps the previous one in this process. */
  private ticking: Promise<MailCheckRoundReport | null> | null = null;
  /** The mail mode last acted on, so a change is said once rather than every round. */
  private lastMode: string | null = null;
  /** Whether the missing Firebase was said by this process. */
  private noFirebaseSaid = false;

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
    this.logger.log(`[MAIL_CHECK] scheduler started - a round is claimed at most every tick`);
  }

  onModuleDestroy(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  /**
   * One tick: claims the round if it is due and sends it. Never throws - a failure is logged at ERROR
   * and the next tick tries the next round. A tick that finds the previous one still running skips,
   * and says so: a round that outlives a tick is a fact to read, not to hide.
   */
  async tick(): Promise<MailCheckRoundReport | null> {
    if (this.ticking) {
      this.logger.warn(
        '[MAIL_CHECK] the previous round is still sending - this tick claims nothing'
      );
      return null;
    }
    this.ticking = this.runTick()
      .catch((e: unknown) => {
        this.logger.error(`[MAIL_CHECK] round FAILED - nothing more sent this round: ${String(e)}`);
        return null;
      })
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async runTick(): Promise<MailCheckRoundReport | null> {
    // Before the claim: an estate with no Firebase (a local stack) sends no push of any kind, said
    // at boot by `AppController` - and here once, never every round.
    if (getApps().length === 0) {
      if (!this.noFirebaseSaid) {
        this.noFirebaseSaid = true;
        this.logger.warn('[MAIL_CHECK] Firebase is not initialised - no round is claimed or sent');
      }
      return null;
    }
    const manager = this.pushTokenRepo.manager;
    const round = await claimMailCheckRound(manager);
    if (round === null) return null;
    const mode = await readMailMode(manager, this.logger);
    if (mode !== this.lastMode) {
      this.logger.log(
        `[MAIL_CHECK] mail_mode=${mode} - iPhones are ${mode === 'on' ? '' : 'not '}woken`
      );
      this.lastMode = mode;
    }
    if (mode !== 'on') return null;
    return this.sendRound(round);
  }

  /**
   * Sends round `round` to every subscribed iPhone, {@link MAIL_CHECK_SEND_CHUNK} per FCM call, and
   * handles ONE answer per token: a device that fails never costs the others their check.
   */
  private async sendRound(round: number): Promise<MailCheckRoundReport> {
    const destinations = await findMailCheckDestinations(this.pushTokenRepo.manager);
    const report: MailCheckRoundReport = {
      round,
      subscribed: destinations.length,
      sent: 0,
      failed: 0,
      pruned: 0,
    };
    const tally = new PushDeliveryTally('mail_check');
    const traceId = `mail-check-${round}`;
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
          await this.settle(pt, answers[index], round, tally, report);
        }
      }
    } finally {
      PUSH_DELIVERY_RECORDER.record(this.pushTokenRepo.manager, tally, traceId);
    }
    // Debug when nothing is subscribed: an estate with no iPhone asking is the ordinary state, and
    // a line every ten minutes saying so would be noise.
    const line =
      `[MAIL_CHECK] round=${round} subscribed=${report.subscribed} sent=${report.sent} ` +
      `failed=${report.failed} pruned=${report.pruned}`;
    if (report.failed > 0) this.logger.warn(line);
    else if (report.subscribed > 0) this.logger.log(line);
    else this.logger.debug(line);
    return report;
  }

  /** One device's answer: counted, and a refusal logged PER DEVICE (pruned when it proves the token gone). */
  private async settle(
    pt: MailCheckDestination,
    answer: SendResponse,
    round: number,
    tally: PushDeliveryTally,
    report: MailCheckRoundReport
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
    this.logger[failure.level](
      `[MAIL_CHECK] round=${round} FCM failed user=${pt.userId} device=${cutDeviceId(pt.deviceId)} ${failure.text}`
    );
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
      this.logger.warn(
        `[MAIL_CHECK] round=${round} token gone - registration and subscription deleted user=${pt.userId} device=${cutDeviceId(pt.deviceId)}`
      );
    } catch (e) {
      this.logger.error(
        `[MAIL_CHECK] round=${round} the gone token's registration was NOT deleted user=${pt.userId} device=${cutDeviceId(pt.deviceId)}: ${String(e)}`
      );
    }
  }
}
