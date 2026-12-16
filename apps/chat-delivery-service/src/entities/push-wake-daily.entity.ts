import { Entity, PrimaryColumn, Column } from 'typeorm';

/**
 * One daily wake counter split by the device's app version band and notification state (migration
 * 065; `utils/push-delivery-records.ts`): the same keys as `push_delivery_daily` plus the two
 * dimensions, for the `woken` sends and the `wake_fetch` answers only, so the unfetched rate reads
 * per band and state with one GROUP BY. Aggregate only: no account, no device.
 */
@Entity('push_wake_daily')
export class PushWakeDaily {
  /** The UTC day the batch was recorded on (the database's clock). */
  @PrimaryColumn({ type: 'date' })
  day: string;

  /** The counting path: a send kind for `woken`, `wake_fetch` for an answer. */
  @PrimaryColumn({ type: 'varchar', length: 16 })
  kind: string;

  /** `android` or `ios`; `unknown` for a fetch by a device with no registration left. */
  @PrimaryColumn({ type: 'varchar', length: 16 })
  platform: string;

  /** `woken`, or `served`, `served_again`, `gone`. */
  @PrimaryColumn({ type: 'varchar', length: 16 })
  outcome: string;

  /** The `WakeCode`: `message/visible`, `message/silent` or `envelope`. */
  @PrimaryColumn({ type: 'varchar', length: 96, default: '' })
  code: string;

  /** `major.minor` of the device's stated app version, `unknown` when none. */
  @PrimaryColumn({ name: 'app_version', type: 'varchar', length: 16, default: 'unknown' })
  appVersion: string;

  /** The device's stated `notificationState`, `unknown` when none. */
  @PrimaryColumn({ name: 'notification_state', type: 'varchar', length: 16, default: 'unknown' })
  notificationState: string;

  /** Wakes counted under this key that day. A bigint, read as a string by the driver. */
  @Column({ type: 'bigint', default: 0 })
  count: string;
}
