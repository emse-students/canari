import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

/**
 * THE REDIS ROUTES A DEVICE PURGE STILL OWES (migration 062).
 *
 * A purge deletes a device's rows in one transaction (`MessagingService.purgeDeviceRows`), and its
 * routes in `group:members:<g>` - what the gateway delivers on and elects peers from - can only go
 * after that commit, in another store. One row is written IN THE PURGE'S TRANSACTION, so it exists
 * exactly when the rows are gone, and is deleted only once the routes are really dropped
 * (`MessagingService.settleOwedRoutes`): by the purge's caller right after the commit, by the PIN
 * reset's fence reading `applied`, or by the hourly stale-device GC, which drains every row left.
 * A drop that fails keeps the row, accused - durable state, never a clock.
 *
 * Deleted with the account.
 */
@Entity('device_routes_owed')
@Index('IDX_device_routes_owed_user', ['userId'])
export class DeviceRoutesOwed {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** The account whose routes are owed. */
  @Column({ type: 'varchar', length: 255 })
  userId: string;

  /** The purged device; NULL for every route of the account. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  deviceId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
