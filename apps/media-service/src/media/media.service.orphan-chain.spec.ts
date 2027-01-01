/**
 * The chain behind the two production switches, end to end in one index:
 * the reconciler REGISTERS an object nobody tracked, the classification pass then classifies it
 * `ephemeral`, and the idle sweep must NOT take it until one whole idle window after the
 * REGISTRATION (never after the object's age). A break anywhere in that chain deletes a file whose
 * only fault was being old, the failure the pre-flip checklist (item 4) exists to prevent.
 */
import { Logger } from '@nestjs/common';
import { MediaService } from './media.service';
import { memoryIndex } from './media-index-memory';
import type { MediaIndex } from './media-index';

beforeAll(() => Logger.overrideLogger(false));

const IDLE_DAYS = 45;
const DAY = 86_400_000;
const ORPHAN = '11111111-1111-4111-8111-111111111111';

type Entry = {
  createdAt: number;
  lastAccessAt: number;
  size?: number;
  retentionClass?: string;
  ownerId?: string;
  publicAsset?: boolean;
  idleRetentionMs?: number;
  purgedAt?: number;
};
type Internals = {
  meta: MediaIndex<Entry>;
  storage: Record<string, unknown>;
  logger: Record<string, unknown>;
  unindexedLogged: Set<string>;
  sweepIntervalMs: number;
  runSweep: (now?: number) => Promise<void>;
};

/** The entry as the index holds it: every read goes through a section. */
function entryOf(internals: Internals): Promise<Entry> {
  return internals.meta.section(() => ({ ...internals.meta.items[ORPHAN] }));
}

beforeEach(() => {
  jest
    .spyOn(MediaService.prototype, 'readRetention')
    .mockReturnValue({ chatReelDays: 30, idleFileDays: IDLE_DAYS, mediaTombstoneDays: 90 });
});
afterEach(() => jest.restoreAllMocks());

function build(): { service: MediaService; deleted: string[]; internals: Internals } {
  const service = Object.create(MediaService.prototype) as MediaService;
  const internals = service as unknown as Internals;
  const deleted: string[] = [];
  internals.meta = memoryIndex<Entry>({});
  internals.storage = {
    delete: (id: string) => {
      deleted.push(id);
      return Promise.resolve();
    },
    // One object, 300 days old, that no index entry knows.
    listObjects: () =>
      Promise.resolve(
        deleted.includes(ORPHAN)
          ? []
          : [{ id: ORPHAN, size: 1234, lastModifiedMs: Date.now() - 300 * DAY }]
      ),
  };
  internals.logger = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  internals.unindexedLogged = new Set();
  internals.sweepIntervalMs = 60_000;
  return { service, deleted, internals };
}

describe('reconciler -> classification -> sweep', () => {
  it('names the ids it would register in an info line, in a dry run too', async () => {
    const { service, internals } = build();
    const lines: string[] = [];
    internals.logger.log = (m: string) => lines.push(m);
    const result = await service.reclaimOrphans(false);
    expect(result.toRegister.map((i) => i.id)).toEqual([ORPHAN]);
    expect(lines.some((l) => l.includes('would register 1 untracked') && l.includes(ORPHAN))).toBe(
      true
    );
    expect(await entryOf(internals).catch(() => undefined)).not.toMatchObject({ size: 1234 });
  });

  it('registers the orphan unclassified, ownerless and private, with the clock started NOW', async () => {
    const { service, internals } = build();
    const now = Date.now();

    const result = await service.reclaimOrphans(true, now);

    expect(result.registered).toBe(1);
    const entry = await entryOf(internals);
    // No owner: an account erasure cannot reach it (checklist g, documented residual).
    expect(entry.ownerId).toBeUndefined();
    expect(entry.retentionClass).toBeUndefined();
    expect(entry.publicAsset).toBeFalsy();
    expect(entry.lastAccessAt).toBe(now);
    expect(entry.size).toBe(1234);
  });

  it('does not sweep the classified orphan before one idle window after its REGISTRATION', async () => {
    const { service, deleted, internals } = build();
    const registeredAt = Date.now();
    await service.reclaimOrphans(true, registeredAt);

    // Unclassified: the sweep is an allowlist, it keeps the entry whatever its age.
    await (internals as unknown as { purgeExpiredMedia: () => Promise<void> }).purgeExpiredMedia();
    expect(deleted).toEqual([]);

    // The classification pass decides `ephemeral` (the 300-day-old object cited by nothing).
    expect(await service.setRetentionClass([ORPHAN], 'ephemeral', true)).toBe(1);
    const entry = await entryOf(internals);
    expect(entry.retentionClass).toBe('ephemeral');
    expect(entry.idleRetentionMs).toBe(IDLE_DAYS * DAY);

    // The object is 300 days old, but its idle clock is the registration: kept now...
    await (internals as unknown as { purgeExpiredMedia: () => Promise<void> }).purgeExpiredMedia();
    expect(deleted).toEqual([]);
    expect((await entryOf(internals)).purgedAt).toBeUndefined();
  });

  it('takes it once the idle window since registration has passed', async () => {
    const { service, deleted, internals } = build();
    // Registered 46 days ago: the window of 45 days has run out since the registration.
    await service.reclaimOrphans(true, Date.now() - (IDLE_DAYS + 1) * DAY);
    await service.setRetentionClass([ORPHAN], 'ephemeral', true);

    await (internals as unknown as { purgeExpiredMedia: () => Promise<void> }).purgeExpiredMedia();

    expect(deleted).toContain(ORPHAN);
  });
});
