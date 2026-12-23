import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  REFERENT_ACTIVITY_CATEGORY,
  recipientsNotSwitchedOff,
} from '../push/notification-category';
import { quietActivityContent } from '../push/push-content';
import { ACTIVITY_TARGET } from '../push/push-target';
import { PushService, UNTRACED_DATA_KEY } from '../push/push.service';
import type { Hex } from './vss-codec';

/** What decides who is told of an entry kept in a dossier. */
export interface ActivityFacts {
  /** The devices that hold the dossier's current key (`VssDossier.readers`). */
  readers: Hex[];
  /** The depositor's device, who is never a referent (`VssDossier.depositor`). */
  depositor: Hex | null;
  /** The account a device acts for at the chain's present length, or null when it is out of post. */
  accountOf: (device: Hex) => string | null;
  /** The referent account that wrote the entry; null for a depositor's own entry. */
  writer: string | null;
}

/**
 * THE ACCOUNTS A NEW ENTRY IS TOLD TO: the referents who read the dossier, once each, never the
 * depositor (their device is no referent's) and never the referent who just wrote it. A pure
 * function: whether to tell them at all is the caller's (only an opening or a message is news).
 */
export function activityRecipients(facts: ActivityFacts): string[] {
  const accounts = new Set<string>();
  for (const device of facts.readers) {
    if (device === facts.depositor) continue;
    const account = facts.accountOf(device);
    if (account !== null && account !== facts.writer) accounts.add(account);
  }
  return [...accounts].sort();
}

/**
 * The neutral "new activity" push of the referents' space (owner, 2026-12-19, docs/wiki/
 * vss-referents-space.md#notifications). ON by default (owner, 2026-12-23), one push-only switch (`referent_activity`):
 * `recipientsNotSwitchedOff` drops only the accounts that switched it off, so a referent who never
 * chose is told and an explicit off stays off. Called AFTER the write committed; it never throws - a push is not worth a report.
 *
 * It logs nothing when it works: a log line has a time, and a dossier has only a week
 * (VssService). A failure is logged by its name alone, never the accounts or the dossier.
 */
@Injectable()
export class VssActivityService {
  private readonly logger = new Logger(VssActivityService.name);

  constructor(
    private readonly db: DataSource,
    private readonly push: PushService
  ) {}

  /** Tells `accounts` (already the referents of one dossier) that something happened. */
  async tell(accounts: string[]): Promise<void> {
    if (accounts.length === 0) return;
    let told: string[];
    try {
      told = await recipientsNotSwitchedOff(this.db.manager, REFERENT_ACTIVITY_CATEGORY, accounts);
    } catch (e) {
      // The write is kept either way; nobody is told rather than everybody.
      this.logger.warn(`[VSS] activity: the preference read failed: ${(e as Error).name}`);
      return;
    }
    // One push per account, each in its own try: a failed one does not silence the others.
    for (const account of told) {
      try {
        // UNTRACED: chat-delivery dates nothing of it (its time is the writer's, maybe anonymous).
        await this.push.notifyContent(account, quietActivityContent(), {
          target: ACTIVITY_TARGET,
          [UNTRACED_DATA_KEY]: 'true',
        });
      } catch (e) {
        this.logger.warn(`[VSS] activity: a push failed: ${(e as Error).name}`);
      }
    }
  }
}
