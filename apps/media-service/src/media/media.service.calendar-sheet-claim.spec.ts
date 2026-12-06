/**
 * A space's MONTH CALENDAR objects (its published PDF and PNG, its months' photos) follow the
 * posters' claim rules through one family table (`CLAIM_FAMILIES`): only the member's own fresh
 * `calendar-sheet-pending` upload may be claimed, bound to one space, and the release moves claimed
 * calendar objects and nothing else - neither a poster nor a post's image.
 */
import { MediaService, POSTER_CLAIM_WINDOW_MS, POSTER_PENDING_TTL_MS } from './media.service';
import { clientRetentionClass } from './media.controller';
import { memoryIndex } from './media-index-memory';
import type { MediaIndex } from './media-index';

const ALICE = 'alice';
const BOB = 'bob';
const id = (n: number) =>
  `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const NOW = 1_800_000_000_000;
const SPACE = 'calendar:space-1';

type Entry = {
  createdAt: number;
  lastAccessAt: number;
  purgedAt?: number;
  retentionClass?: string;
  ownerId?: string;
  claimedFor?: string;
};

function serviceWith(items: Record<string, Entry>): MediaService {
  const service = Object.create(MediaService.prototype) as MediaService;
  const internals = service as unknown as {
    meta: MediaIndex<Entry>;
    logger: { log: () => void; warn: () => void; debug: () => void };
  };
  internals.meta = memoryIndex(items);
  internals.logger = { log: () => {}, warn: () => {}, debug: () => {} };
  return service;
}

const upload = (extra: Partial<Entry> = {}): Entry => ({
  createdAt: NOW - 60_000,
  lastAccessAt: NOW - 60_000,
  retentionClass: 'calendar-sheet-pending',
  ownerId: ALICE,
  ...extra,
});

describe('claimCalendarSheets', () => {
  it("claims the member's own fresh calendar upload, bound to its space, idempotently", async () => {
    const items: Record<string, Entry> = { [id(1)]: upload() };
    const service = serviceWith(items);
    expect(await service.claimCalendarSheets([id(1)], ALICE, SPACE, NOW)).toEqual({
      claimed: [id(1)],
      refused: [],
    });
    expect([items[id(1)].retentionClass, items[id(1)].claimedFor]).toEqual([
      'calendar-sheet',
      SPACE,
    ]);
    expect(
      await service.claimCalendarSheets([id(1)], ALICE, SPACE, NOW + 2 * POSTER_CLAIM_WINDOW_MS)
    ).toEqual({ claimed: [id(1)], refused: [] });
    expect((await service.claimCalendarSheets([id(1)], ALICE, 'other', NOW)).refused).toEqual([
      id(1),
    ]);
  });

  it("refuses another member's upload, a poster upload and any other surface's object", async () => {
    const items: Record<string, Entry> = {
      [id(1)]: upload({ ownerId: BOB }),
      [id(2)]: upload({ retentionClass: 'poster-pending' }),
      [id(3)]: upload({ retentionClass: 'archive' }),
      [id(4)]: upload({ createdAt: NOW - POSTER_CLAIM_WINDOW_MS - 1 }),
    };
    const service = serviceWith(items);
    const out = await service.claimCalendarSheets([1, 2, 3, 4].map(id), ALICE, SPACE, NOW);
    expect(out).toEqual({ claimed: [], refused: [1, 2, 3, 4].map(id) });
    expect(items[id(2)].retentionClass).toBe('poster-pending');
  });
});

describe('releaseCalendarSheets', () => {
  it('releases a claimed calendar object and NOTHING else - not even a claimed poster', async () => {
    const items: Record<string, Entry> = {
      [id(1)]: upload({ retentionClass: 'calendar-sheet', claimedFor: SPACE }),
      [id(2)]: upload({ retentionClass: 'poster-association', claimedFor: 'booking' }),
      [id(3)]: upload({ retentionClass: 'archive' }),
      [id(4)]: upload(),
    };
    const service = serviceWith(items);
    expect(await service.releaseCalendarSheets([1, 2, 3, 4].map(id))).toEqual({
      released: [id(1)],
      refused: [id(2), id(3), id(4)],
    });
    expect([1, 2, 3, 4].map((n) => items[id(n)].retentionClass)).toEqual([
      'ephemeral',
      'poster-association',
      'archive',
      'calendar-sheet-pending',
    ]);
    // And the posters' release does not reach a calendar object either.
    items[id(1)] = upload({ retentionClass: 'calendar-sheet', claimedFor: SPACE });
    expect((await service.releasePosters([id(1)])).refused).toEqual([id(1)]);
  });

  it('lists the claimed calendar objects apart from the posters', async () => {
    const service = serviceWith({
      [id(1)]: upload({ retentionClass: 'calendar-sheet', claimedFor: SPACE }),
      [id(2)]: upload({ retentionClass: 'poster', claimedFor: 'booking' }),
      [id(3)]: upload(),
    });
    expect(await service.listCalendarSheets()).toEqual([{ mediaId: id(1), spaceId: SPACE }]);
    expect(await service.listPosters()).toEqual([{ mediaId: id(2), spaceId: 'booking' }]);
  });
});

describe('the calendar classes, the sweep, the erasure and the upload', () => {
  it('sweeps an unclaimed upload by age, keeps a claimed one, and keeps it past its uploader', async () => {
    const service = serviceWith({ [id(1)]: upload({ retentionClass: 'calendar-sheet' }) });
    const internals = service as unknown as {
      isDue: (e: Entry, now: number) => boolean;
      survivesAccountDeletion: (e: Entry) => boolean;
    };
    expect(internals.isDue(upload({ createdAt: NOW - POSTER_CLAIM_WINDOW_MS }), NOW)).toBe(false);
    expect(internals.isDue(upload({ createdAt: NOW - POSTER_PENDING_TTL_MS - 1 }), NOW)).toBe(true);
    expect(
      internals.isDue(
        upload({ retentionClass: 'calendar-sheet', createdAt: 0, lastAccessAt: 0 }),
        NOW
      )
    ).toBe(false);
    expect(internals.survivesAccountDeletion(upload({ retentionClass: 'calendar-sheet' }))).toBe(
      true
    );
    expect(await service.setRetentionClass([id(1)], 'ephemeral')).toBe(0);
  });

  it('lets a client name the pending class at upload, never the claimed one', () => {
    expect(clientRetentionClass('calendar-sheet-pending')).toBe('calendar-sheet-pending');
    expect(() => clientRetentionClass('calendar-sheet')).toThrow('is not a client upload class');
  });
});
