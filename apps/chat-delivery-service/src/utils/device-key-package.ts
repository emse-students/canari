import type { DataSource, EntityManager } from 'typeorm';

/** What a `register-device` call writes into a device's one static `key_package` row. */
export interface DeviceKeyPackageWrite {
  userId: string;
  deviceId: string;
  keyPackage: string;
  /** The package's own MLS lifetime end; `null` is written too, since it belongs to the payload. */
  notAfter: Date | null;
  /** `undefined` keeps what an existing row holds (the client did not say). */
  deviceName?: string;
  deviceOs?: string;
  deviceAppVersion?: string;
  /**
   * The device's stated push outcome (`parsePushOutcome`), or `null` when it stated none - written
   * as given on every call, never kept from an earlier one.
   */
  pushOutcome?: string | null;
  /** The device's stated notification state (`parseNotificationState`), `null` when it stated none. */
  notificationState?: string | null;
  /** The stated Android channel importances, `null` when none. */
  notificationChannels?: string | null;
  /**
   * The "Mes notes" capability the build states (`parseSelfConversationVersion`), 0 when it states
   * none - written as given on every call, so an older build reinstalled on the same id is 0 again.
   */
  selfConversationVersion?: number;
  /**
   * The "composed titles" capability the build states (`parseComposedTitlesVersion`), 0 when it
   * states none - written as given on every call, like `selfConversationVersion`.
   */
  composedTitlesVersion?: number;
}

/**
 * Takes the ACCOUNT's enrolment lock in the transaction `m` carries, until it ends: a Postgres
 * transaction-scoped advisory lock, so no clock ends it.
 *
 * Taken by the two writers whose order matters: `register-device` (a key package written) and the
 * PIN reset (the account's devices read, then purged, in the transaction that deletes the PIN
 * verifier). A registration therefore commits wholly before the reset's read - its device is purged
 * - or waits for the reset's commit - its device survives it - and never lands in between, where
 * the reset's list would miss it and leave it holding state sealed under the PIN just reset.
 *
 * EVERY WRITER OF `key_package`, and why the others need no such lock:
 * - INSERTS: `register-device` alone ({@link upsertDeviceKeyPackage}), under this lock;
 * - UPDATES: `register-device` (the same upsert) and `PATCH .../metadata`, a single
 *   `UPDATE ... WHERE` that touches only a row still there - it can never put back a row a purge
 *   deleted, so it creates nothing the reset's read could miss;
 * - DELETES: the device purge (`MessagingService.purgeDeviceRows`: the PIN reset under this lock,
 *   the device ban, the stale-device GC) and the account erasure (`deleteKeyPackagesInOrder`) - a
 *   delete racing the reset's read only takes away a device the reset would have purged anyway.
 *
 * FIRST IN THE ONE ORDER of `utils/seat-eviction.ts`: neither holder takes it while holding a seat
 * lock or a key package row.
 */
export async function takeEnrolmentLock(
  m: Pick<EntityManager, 'query'>,
  userId: string
): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`enrolment:${userId}`]);
}

/**
 * Writes a device's static KeyPackage row in ONE statement, and answers whether it was created.
 *
 * THE READ-THEN-INSERT IT REPLACES RACED ITSELF. Production 2026-11-07 (`1.6.6`): two
 * `register-device` requests for one device started in the same millisecond, both read "no row",
 * both inserted, and the second insert hit `UNIQUE ("userId", "deviceId")` and answered 500. The
 * `ON CONFLICT` arm takes the existing row under the conflict's row lock, so two registrations of
 * one device serialise in the database: both succeed, one row remains, and the later one's package
 * is the one kept - exactly what two sequential calls left behind.
 *
 * THE SEMANTICS ARE THE ONES THE TWO BRANCHES HAD, column by column:
 * - `keyPackage` and `notAfter` are always overwritten, `notAfter` even with `null`: the date is a
 *   property of the package, and the previous package's date would refuse one that works;
 * - `deviceName`, `deviceOs` and `deviceAppVersion` are overwritten only when this call carries
 *   them (`COALESCE`): an absent field keeps what the row holds;
 * - `createdAt` is reset to now on every registration, deliberately: the device list's cutoff and
 *   `lastResortDeadline` read it as the enrolment's date (see `KeyPackage.notAfter`);
 * - `id` is `newId` only when the row is created; an existing row keeps its own.
 *
 * `inserted` comes from `xmax = 0`, which holds only for a row this statement created: an updated
 * row version carries the updating transaction's id there.
 */
export async function upsertDeviceKeyPackage(
  db: Pick<DataSource, 'query'>,
  write: DeviceKeyPackageWrite,
  newId: string,
  now: Date = new Date()
): Promise<{ inserted: boolean }> {
  const rows = (await db.query(
    `INSERT INTO key_package
       (id, "userId", "deviceId", "keyPackage", "notAfter", "deviceName", "deviceOs",
        "deviceAppVersion", "createdAt", "pushOutcome", "notificationState", "notificationChannels",
        "selfConversationVersion", "composedTitlesVersion")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT ("userId", "deviceId") DO UPDATE SET
       "keyPackage" = EXCLUDED."keyPackage",
       "notAfter" = EXCLUDED."notAfter",
       "deviceName" = COALESCE(EXCLUDED."deviceName", key_package."deviceName"),
       "deviceOs" = COALESCE(EXCLUDED."deviceOs", key_package."deviceOs"),
       "deviceAppVersion" = COALESCE(EXCLUDED."deviceAppVersion", key_package."deviceAppVersion"),
       "createdAt" = EXCLUDED."createdAt",
       "pushOutcome" = EXCLUDED."pushOutcome",
       "notificationState" = EXCLUDED."notificationState",
       "notificationChannels" = EXCLUDED."notificationChannels",
       "selfConversationVersion" = EXCLUDED."selfConversationVersion",
       "composedTitlesVersion" = EXCLUDED."composedTitlesVersion"
     RETURNING (xmax = 0) AS inserted`,
    [
      newId,
      write.userId,
      write.deviceId,
      write.keyPackage,
      write.notAfter,
      write.deviceName ?? null,
      write.deviceOs ?? null,
      write.deviceAppVersion ?? null,
      now,
      write.pushOutcome ?? null,
      write.notificationState ?? null,
      write.notificationChannels ?? null,
      write.selfConversationVersion ?? 0,
      write.composedTitlesVersion ?? 0,
    ]
  )) as Array<{ inserted: boolean }>;
  return { inserted: rows[0]?.inserted === true };
}
