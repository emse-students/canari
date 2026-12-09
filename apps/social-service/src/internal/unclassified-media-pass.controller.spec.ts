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
