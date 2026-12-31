import { Column, Entity, PrimaryColumn } from 'typeorm';

/** Singleton row (id=1) holding platform-wide settings toggled by global admins. */
@Entity('platform_config')
export class PlatformConfig {
  @PrimaryColumn({ type: 'int', default: 1 })
  id!: number;

  /** When true, only global admins may authenticate and use authenticated APIs. */
  @Column({ name: 'maintenance_enabled', type: 'boolean', default: false })
  maintenanceEnabled!: boolean;

  /** Optional message shown to users blocked by maintenance mode. */
  @Column({ name: 'maintenance_message', type: 'text', nullable: true })
  maintenanceMessage!: string | null;

  /** Minimum client semver required before MLS unlock (major.minor.patch). */
  @Column({
    name: 'min_client_version',
    type: 'varchar',
    length: 32,
    default: '0.0.0',
  })
  minClientVersion!: string;

  /** Which payment provider PaymentService routes to (WP-LYDIA-1). Admin-editable, no restart needed.
   *  'disabled' (9 chars, fits VARCHAR(16): no migration) turns every checkout and onboarding off. */
  @Column({
    name: 'payment_provider',
    type: 'varchar',
    length: 16,
    default: 'disabled',
  })
  paymentProvider!: 'lydia' | 'disabled';

  /** The server's kill switch for calls (migration 014): which calls may start on this estate. */
  @Column({
    name: 'calls_mode',
    type: 'varchar',
    length: 16,
    default: 'off',
  })
  callsMode!: CallsMode;

  /** The server's kill switch for lives (migration 015): whether the live routes may answer. */
  @Column({
    name: 'lives_mode',
    type: 'varchar',
    length: 16,
    default: 'off',
  })
  livesMode!: LivesMode;

  /**
   * DEAD COLUMN (migration 020): the checkpoint-skip switch was removed on 2026-12-26 and NOTHING reads
   * or writes it any more - a receive-only drain always defers its checkpoint. It stays mapped, and in
   * the database, only so that an image older than this change keeps working; the drop is
   * docs/wiki/backlog.d/drop-answer-unlock-checkpoint-skip-columns.md. Never use it.
   */
  @Column({
    name: 'checkpoint_skip_mode',
    type: 'varchar',
    length: 16,
    default: 'off',
  })
  checkpointSkipMode?: string;

  /**
   * DEAD COLUMN (migration 041): the call-answer switch was removed on 2026-12-26 and NOTHING reads or
   * writes it any more - a native answer always joins under the keypad. Same fate as
   * `checkpointSkipMode`: mapped and kept until the held drop. Never use it.
   */
  @Column({
    name: 'call_answer_unlock_mode',
    type: 'varchar',
    length: 16,
    default: 'off',
  })
  callAnswerUnlockMode?: string;

  /**
   * Whether the Mail tab (the school mailbox inside Canari) is shown to eligible accounts (migration
   * 033). Published by `GET /api/version` as `mail.mode`; it does NOT gate the web relay, which is
   * chat-gateway's own `MAIL_RELAY_ENABLED`.
   */
  @Column({
    name: 'mail_mode',
    type: 'varchar',
    length: 16,
    default: 'off',
  })
  mailMode!: MailMode;

  /**
   * What chat-delivery-service's commit gate does with an external commit by a user holding no leaf
   * (migration 050, slice 5 of the admission fix-forward): `count` accepts and counts it, `refuse`
   * answers it 403 `EXTERNAL_ENTRY_NOT_ADMITTED` before the epoch moves. Read per commit by that
   * service; flipped in the database by the lead, with no admin screen.
   */
  @Column({
    name: 'admission_gate_mode',
    type: 'varchar',
    length: 8,
    default: 'count',
  })
  admissionGateMode?: 'count' | 'refuse';

  /**
   * Which relay carries a group call (migration 023, `cloudflare` allowed by 026). Read by chat-delivery-service at a
   * group call's `initiate`; published by `GET /api/version` as `calls.relay`.
   */
  @Column({
    name: 'call_relay',
    type: 'varchar',
    length: 16,
    default: 'none',
  })
  callRelay!: CallRelay;

  /**
   * The date every Lydia contract year starts on (migration 024), `YYYY-MM-DD`; NULL = not
   * configured. Read by `LydiaContractService` only, never published (docs/wiki/lydia-contract-flux.md).
   */
  @Column({ name: 'lydia_contract_anniversary', type: 'date', nullable: true })
  lydiaContractAnniversary!: string | null;

  /**
   * The rest of the Lydia contract terms (migration 024): `LydiaContractTerms`, validated by
   * `parseLydiaContractTerms` on every write and read; NULL = nothing entered. Confidential: read by
   * `LydiaContractService` only, never published.
   */
  @Column({ name: 'lydia_contract', type: 'jsonb', nullable: true })
  lydiaContract!: unknown;

  /**
   * The retention durations, in days (migration 025, `../retention.ts`): read at the CREATION of each
   * item by the service that stamps its expiry, so a change applies to new content only. Published by
   * `GET /api/version` as `retention`, which the privacy policy renders.
   */
  @Column({ name: 'retention_reel_days', type: 'int', default: 365 })
  retentionReelDays!: number;

  /** See {@link retentionReelDays}: a live replay, from the live's end. */
  @Column({ name: 'retention_live_replay_days', type: 'int', default: 3 })
  retentionLiveReplayDays!: number;

  /** See {@link retentionReelDays}: a CanaReel sent in a conversation, from its upload or hold. */
  @Column({ name: 'retention_chat_reel_days', type: 'int', default: 30 })
  retentionChatReelDays!: number;

  /** See {@link retentionReelDays}: a file sent in a conversation, from its last download. */
  @Column({ name: 'retention_idle_file_days', type: 'int', default: 90 })
  retentionIdleFileDays!: number;

  /**
   * Salon messages (migration 057), from their creation. Unlike the four above these three are read by
   * NO service: social-service's database trigger stamps `expiresAt` from the column at the INSERT
   * (docs/wiki/decisions/retention-expiry-by-trigger.md). Never below 365: the client's seed floor.
   */
  @Column({ name: 'retention_channel_message_days', type: 'int', default: 365 })
  retentionChannelMessageDays!: number;

  /** See {@link retentionChannelMessageDays}: a deleted salon message's client-id trace, from its deletion. */
  @Column({ name: 'retention_channel_tombstone_days', type: 'int', default: 30 })
  retentionChannelTombstoneDays!: number;

  /** See {@link retentionChannelMessageDays}: an in-app notification, from its creation. */
  @Column({ name: 'retention_notification_days', type: 'int', default: 90 })
  retentionNotificationDays!: number;

  /** An opening reminder (migration 058), from its opening instant. Trigger-stamped, like the three above. */
  @Column({ name: 'retention_opening_reminder_days', type: 'int', default: 30 })
  retentionOpeningReminderDays!: number;

  /** A handled content report (migration 058), from its handling. Never below 90: the moderation journal's window. */
  @Column({ name: 'retention_handled_report_days', type: 'int', default: 90 })
  retentionHandledReportDays!: number;

  /** A live staff cut (migration 058), from the cut. Never below 90: the strike ladder reads 90 days of cuts. */
  @Column({ name: 'retention_live_cut_days', type: 'int', default: 90 })
  retentionLiveCutDays!: number;

  /** A booking or a booking block (migration 058), from the end of its slot. */
  @Column({ name: 'retention_booking_days', type: 'int', default: 365 })
  retentionBookingDays!: number;

  /** A queued MLS frame (migration 058), from its enqueue. Trigger-stamped by chat-delivery. Never below 90: the device liveness window. */
  @Column({ name: 'retention_queued_message_days', type: 'int', default: 90 })
  retentionQueuedMessageDays!: number;

  /** An MLS commit of the replay log (migration 058), from its recording. Trigger-stamped by chat-delivery. */
  @Column({ name: 'retention_commit_log_days', type: 'int', default: 365 })
  retentionCommitLogDays!: number;

  /**
   * The largest file an upload may carry, in MB, measured on the ciphertext (migration 049; owner,
   * 2026-12-14). A CEILING, not a target. Read per request by media-service through social-service's
   * relay, and published to clients by `GET /api/media/limits`.
   */
  @Column({ name: 'media_max_mb', type: 'int', default: 200 })
  mediaMaxMb!: number;
}

/** The bounds of {@link PlatformConfig.mediaMaxMb} and its default - the column's CHECK and DEFAULT. */
export const MEDIA_MAX_MB = { min: 10, max: 1000, default: 200 } as const;

/**
 * Which calls an estate lets start. `off` refuses every call request; `audio` refuses a ring that
 * asks for video; `audio_video` allows both. Read by chat-delivery-service on every call request
 * (`apps/chat-delivery-service/src/utils/calls-mode.ts`, the same three values, held together by the
 * column's CHECK constraint) and published to clients by `GET /api/version`.
 */
export type CallsMode = 'off' | 'audio' | 'audio_video';

/** Every {@link CallsMode}, for the DTO's validation. */
export const CALLS_MODES: readonly CallsMode[] = ['off', 'audio', 'audio_video'];

/**
 * Whether an estate lets lives answer. `off` makes every live route answer 404, as the
 * `LIVE_ENABLED` deploy lock does; `on` lets them answer PROVIDED that lock is on too - the two are
 * ANDed. Read by social-service on every live request (`apps/social-service/src/lives/lives-mode.ts`,
 * the same two values, held together by the column's CHECK constraint), relayed by it to
 * media-service's segment routes, and published to clients by `GET /api/version`.
 */
export type LivesMode = 'off' | 'on';

/** Every {@link LivesMode}, for the DTO's validation. */
export const LIVES_MODES: readonly LivesMode[] = ['off', 'on'];

/**

/**
 * Whether the Mail tab is shown (decision D12 of the mail client). `off` hides it; `on` shows it to
 * accounts whose address is on etu.emse.fr or emse.fr. A client-side display switch only: the web
 * relay has its own server switch (chat-gateway `MAIL_RELAY_ENABLED`).
 */
export type MailMode = 'off' | 'on';

/** Every {@link MailMode}, for the DTO's validation. */
export const MAIL_MODES: readonly MailMode[] = ['off', 'on'];

/**
 * Which relay carries a group call (owner decision D2). `none`: the mesh, and the participant past
 * its cap is refused; `call-service`: our Rust SFU carries the group call from the start (interim,
 * until WP-GC5's mid-call switch); `cloudflare`: Cloudflare Realtime carries it the same way,
 * through chat-delivery's proxy (WP-GC3). Held together with the column's CHECK, chat-delivery's
 * reader and the frontend by `callRelaysAgree.test.ts`.
 */
export type CallRelay = 'none' | 'call-service' | 'cloudflare';

/** Every {@link CallRelay}, for the DTO's validation. */
export const CALL_RELAYS: readonly CallRelay[] = ['none', 'call-service', 'cloudflare'];
