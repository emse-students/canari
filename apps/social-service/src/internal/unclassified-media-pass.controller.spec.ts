import { BadRequestException } from '@nestjs/common';
import { UnclassifiedMediaPassController } from './unclassified-media-pass.controller';

/** `queue-delete` only QUEUES: it writes outbox rows and calls nobody that deletes. */
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function build() {
  const db = { query: jest.fn().mockResolvedValue([]) };
  const pass = { run: jest.fn() };
  const controller = new UnclassifiedMediaPassController(pass as never, db as never);
  return { controller, db, pass };
}

beforeAll(() => {
  process.env.INTERNAL_SECRET = 'queue-secret';
});

describe('POST internal/media/queue-delete', () => {
  it('writes an outbox row and nothing else', async () => {
    const { controller, db, pass } = build();
    const out = await controller.queueDelete(
      { mediaIds: [A, 7], reason: 'group picture replaced' },
      'queue-secret'
    );
    expect(out).toEqual({ queued: 1 });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0][0]).toContain('INSERT INTO media_delete_outbox');
    expect(pass.run).not.toHaveBeenCalled();
  });

  it('refuses a wrong secret and a missing or oversized list', async () => {
    const { controller, db } = build();
    await expect(controller.queueDelete({ mediaIds: [A] }, 'nope')).rejects.toBeDefined();
    await expect(controller.queueDelete({ mediaIds: [] }, 'queue-secret')).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      controller.queueDelete({ mediaIds: Array.from({ length: 51 }, () => A) }, 'queue-secret')
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('the cross-service claim route is gone', () => {
  it('no controller method can un-queue an owed delete on a peer service request', () => {
    // A claim that dropped the outbox row BEFORE the peer's own ownership check let any member
    // cancel someone else's owed delete (vault rows included). Citations never touch the queue now:
    // the drain drops a row itself once its scan sees the committed citation.
    const methods = Object.getOwnPropertyNames(UnclassifiedMediaPassController.prototype);
    expect(methods).not.toContain('claimReferences');
    expect(methods.sort()).toEqual(['classify', 'constructor', 'queueDelete']);
  });
});

describe('POST internal/media/classify-unclassified apply switch', () => {
  const saved = process.env.MEDIA_CLASSIFY_APPLY;
  afterEach(() => {
    if (saved === undefined) delete process.env.MEDIA_CLASSIFY_APPLY;
    else process.env.MEDIA_CLASSIFY_APPLY = saved;
  });

  it('ignores an apply request while the switch is off, honours it when on', async () => {
    const { controller, pass } = build();
    pass.run.mockResolvedValue({});
    delete process.env.MEDIA_CLASSIFY_APPLY;
    await controller.classify({ apply: true } as never, 'queue-secret');
    expect(pass.run.mock.calls[0][0]).toBe(false);
    process.env.MEDIA_CLASSIFY_APPLY = '1';
    await controller.classify({ apply: true } as never, 'queue-secret');
    expect(pass.run.mock.calls[1][0]).toBe(true);
  });
});
