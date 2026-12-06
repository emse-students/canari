import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

/**
 * THE REDIS ROUTES A DEVICE PURGE STILL OWES (migration 062).
 *
 * A purge deletes a device's rows in one transaction (`MessagingService.purgeDeviceRows`), and its
 * routes in `group:members:<g>` - what the gateway delivers on and elects peers from - can only go
 * after that commit, in another store. One row is written IN THE PURGE'S TRANSACTION, so it exists
 * exactly when the rows are gone, with the groups those rows named.
 *
 * The purge's caller and the PIN reset's fence drop the routes in those KNOWN groups at once
 * (`MessagingService.dropOwedRoutes`) - no keyspace scan on a user's request - and never delete the
 * row. ONLY the hourly stale-device GC deletes it (`MessagingService.retireOwedRoutes`), once its
 * single walk of every routing set found and dropped every route of the device: a route left in a
 * group the rows did not name, by another path's failed SREM, is dropped there too. A failure keeps
 * the row, accused - durable state, never a clock.
 *
 * Deleted with the account.
 */
@Entity('device_routes_owed')
@Index('IDX_device_routes_owed_user', ['userId'])
export class DeviceRoutesOwed {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** The account of the purged device. */
  @Column({ type: 'varchar', length: 255 })
  userId: string;

  /** The purged device. */
  @Column({ type: 'varchar', length: 255 })
  deviceId: string;

  /** The groups the purge's rows named: where its routes are dropped without a scan. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  groupIds: string[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
