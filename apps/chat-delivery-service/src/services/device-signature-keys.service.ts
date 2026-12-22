import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { DeviceSignatureKey } from '../entities/device-signature-key.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { readKeyPackageLeaf } from '../utils/key-package-leaf';
import { RefusalCode } from '../utils/refusal-codes';

/** Which upload a batch of KeyPackages came from - named in every log line so a refusal is placed. */
export type KeyPackageSource = 'register-device' | 'prekeys';

/**
 * The durable history of every device's MLS signature keys (see {@link DeviceSignatureKey}).
 *
 * ONE writer and ONE reader, so the rule "a key is recorded only when its credential names the
 * device that uploaded it" is written once.
 */
@Injectable()
export class DeviceSignatureKeysService {
  private readonly logger = new Logger(DeviceSignatureKeysService.name);

  constructor(
    @InjectRepository(DeviceSignatureKey)
    private readonly keyRepo: Repository<DeviceSignatureKey>,
    @InjectRepository(KeyPackage)
    private readonly keyPackageRepo: Repository<KeyPackage>
  ) {}

  /**
   * Records the signature keys carried by a batch of KeyPackages a device is uploading.
   *
   * Called BEFORE the packages are stored, so a failure here fails the upload and the client's retry
   * re-sends the same batch - rather than a stored pool whose key history is missing, which nothing
   * would ever retry.
   *
   * A batch holding ANY package that does not parse, or whose credential names ANOTHER device, is
   * REFUSED whole, and nothing of it is stored. A package naming someone else is what a member
   * would add to a group as that someone else - the server was the only party placed to stop it
   * before it reached a tree, and it did not look. MEASURED BEFORE REFUSED, 2026-09-29: every stored
   * package on both estates (production 38 525 over 870 devices, dev 38 177 over 857) parsed and
   * named its uploader, and every device carried exactly one key - so no shipped client trips it.
   *
   * `manager`, when given, is the caller's transaction (`register-device`, under the enrolment
   * lock): the keys are written through it, never through a second pool connection.
   */
  async record(
    userId: string,
    deviceId: string,
    keyPackages: string[],
    source: KeyPackageSource,
    manager?: EntityManager
  ): Promise<void> {
    const expected = `${userId}:${deviceId}`;
    const keys = new Set<string>();
    let unreadable = 0;
    let foreign = 0;
    for (const keyPackage of keyPackages) {
      const leaf = readKeyPackageLeaf(keyPackage);
      if (!leaf) unreadable++;
      else if (leaf.identity !== expected) foreign++;
      else keys.add(leaf.signatureKey);
    }
    if (unreadable > 0 || foreign > 0) {
      this.logger.error(
        `[DEVICE_KEY] REFUSED source=${source} user=${userId} device=${deviceId}` +
          ` unreadable=${unreadable} foreignIdentity=${foreign} of=${keyPackages.length}`
      );
      // The code is what a client classifies on; both arms share it because both mean "this client
      // minted something no member may add", and neither is retryable.
      throw new BadRequestException({
        code: RefusalCode.KEY_PACKAGE_IDENTITY_INVALID,
        message: 'Every key package must parse and name the device uploading it',
        unreadable,
        foreignIdentity: foreign,
      });
    }

    const inserted = await (manager?.getRepository(DeviceSignatureKey) ?? this.keyRepo)
      .createQueryBuilder()
      .insert()
      .into(DeviceSignatureKey)
      .values([...keys].map((signatureKey) => ({ userId, deviceId, signatureKey })))
      .orIgnore()
      .returning(['id'])
      .execute();
    // Only a NEW key is worth a line: the same key arrives with every pool refill, and a line per
    // refill is one its reader learns to skip.
    const fresh = Array.isArray(inserted.raw) ? inserted.raw.length : 0;
    if (fresh > 0) {
      this.logger.log(
        `[DEVICE_KEY] RECORDED source=${source} user=${userId} device=${deviceId} new=${fresh}`
      );
    }
  }

  /**
   * Every signature key the device has published, oldest first: the history, plus the key in its
   * CURRENT static KeyPackage, which is what answers for a device that has uploaded nothing since
   * the history began (migration 027 has no backfill for that reason).
   */
  async keysFor(userId: string, deviceId: string): Promise<string[]> {
    const rows = await this.keyRepo.find({
      where: { userId, deviceId },
      order: { firstSeenAt: 'ASC' },
    });
    const keys = rows.map((row) => row.signatureKey);
    const current = await this.keyPackageRepo.findOne({ where: { userId, deviceId } });
    if (current) {
      const leaf = readKeyPackageLeaf(current.keyPackage);
      if (leaf?.identity === `${userId}:${deviceId}`) {
        if (!keys.includes(leaf.signatureKey)) keys.push(leaf.signatureKey);
      } else {
        // No ids: this serves a referent's identity check too, and would name the signer (below).
        this.logger.error('[DEVICE_KEY] current key package unreadable or foreign');
      }
    }
    // NAMES NOBODY: a referent's phone asks for the keys of the account that signed a VSS report, and
    // a line here would name the signer at the second (docs/wiki/vss-referents-space.md, "The screens").
    this.logger.debug(`[DEVICE_KEY] served keys=${keys.length}`);
    return keys;
  }

  /**
   * Each key the history RECORDED, with the instant this server first saw it, oldest first - the
   * evidence a client weighs before saying "a new device was added": a key first seen long ago is a
   * device coming back into a tree, not a new one (mls-protocol, "New-device notices").
   *
   * ONLY RECORDED KEYS ARE DATED. The current package key {@link keysFor} appends for a device that
   * uploaded nothing since the history began has no date, and is left out rather than given one: a
   * key with no recorded date predates the history, which is itself the answer.
   */
  async firstSeenFor(
    userId: string,
    deviceId: string
  ): Promise<Array<{ signatureKey: string; firstSeenAt: string }>> {
    const rows = await this.keyRepo.find({
      where: { userId, deviceId },
      order: { firstSeenAt: 'ASC' },
    });
    // Names nobody, as `keysFor` above: the same route reads both.
    this.logger.debug(`[DEVICE_KEY] dated keys=${rows.length}`);
    return rows.map((row) => ({
      signatureKey: row.signatureKey,
      firstSeenAt: row.firstSeenAt.toISOString(),
    }));
  }
}
