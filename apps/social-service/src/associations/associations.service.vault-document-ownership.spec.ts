import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { AssociationsService } from './associations.service';

/**
 * A vault document is created only from an object the caller uploaded, and that is checked BEFORE
 * the `association` class is applied: the row is what later releases the object, so it must name
 * the caller's own upload. A refusal writes nothing and classifies nothing.
 */
const ASSO = '11111111-1111-4111-8111-111111111111';
const MEDIA = '22222222-2222-4222-8222-222222222222';
const dto = {
  name: 'Statutes',
  mediaId: MEDIA,
  mimeType: 'application/pdf',
  size: 10,
} as never;

function make(post: jest.Mock) {
  const qb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(null),
    getRawOne: jest.fn().mockResolvedValue({ total: '0' }),
  };
  // The transaction runs its callback; `events` records the order lock -> ownership -> write.
  const events: string[] = [];
  const tx = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('pg_advisory_xact_lock')) events.push('lock');
      if (sql.startsWith('DELETE FROM media_delete_outbox')) events.push('unqueue');
      return [];
    }),
    save: jest.fn(async (v: object) => {
      events.push('write');
      return { id: 'd1', ...v };
    }),
  };
  const docRepo = {
    createQueryBuilder: jest.fn(() => qb),
    create: jest.fn((v: object) => v),
    save: tx.save,
    manager: { transaction: jest.fn(async (work: (m: typeof tx) => unknown) => work(tx)) },
  };
  const assoRepo = { findOne: jest.fn().mockResolvedValue({ id: ASSO, documentQuotaBytes: 1e9 }) };
  const service = new AssociationsService(
    assoRepo as never,
    undefined as never,
    undefined as never,
    undefined as never,
    docRepo as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    { post } as never,
    undefined as never,
    undefined as never,
    { enabled: () => false, tell: async () => 0 } as never
  );
  jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
  jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
  jest.spyOn(service['logger'], 'debug').mockImplementation(() => undefined);
  return { service, docRepo, events };
}

let events: string[] = [];
const urlsOf = (post: jest.Mock) => post.mock.calls.map((c) => String(c[0]));

describe('createDocument ownership', () => {
  it('refuses an object the caller did not upload, writes nothing and never classifies', async () => {
    const post = jest.fn(() => of({ data: { owned: [], refused: [MEDIA] } }));
    const { service, docRepo } = make(post);
    await expect(service.createDocument(ASSO, dto, 'u1')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(docRepo.save).not.toHaveBeenCalled();
    expect(urlsOf(post).some((u) => u.includes('retention-class'))).toBe(false);
  });

  it('refuses when ownership cannot be read', async () => {
    const post = jest.fn(() => throwError(() => new Error('down')));
    const { service, docRepo } = make(post);
    await expect(service.createDocument(ASSO, dto, 'u1')).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
    expect(docRepo.save).not.toHaveBeenCalled();
  });

  it('takes the reference lock BEFORE the ownership question and the write, and drops nothing from the queue', async () => {
    const post = jest.fn((url: string) => {
      if (url.includes('internal/owned')) events.push('owned');
      return of({
        data: url.includes('internal/owned') ? { owned: [MEDIA], refused: [] } : { changed: 1 },
      });
    });
    const { service, events: seen } = make(post as never);
    events = seen;
    await service.createDocument(ASSO, dto, 'u1');
    expect(events.slice(0, 3)).toEqual(['lock', 'owned', 'write']);
    expect(events).not.toContain('unqueue');
  });

  it('classifies only after the ownership answer, for the caller own upload', async () => {
    const post = jest.fn((url: string) =>
      of({
        data: url.includes('internal/owned') ? { owned: [MEDIA], refused: [] } : { changed: 1 },
      })
    );
    const { service, docRepo } = make(post as never);
    await service.createDocument(ASSO, dto, 'u1');
    expect(docRepo.save).toHaveBeenCalledTimes(1);
    const urls = urlsOf(post as never);
    expect(urls[0]).toContain('internal/owned');
    expect(urls.length).toBeGreaterThan(1);
  });
});
