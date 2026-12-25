import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import { ErasureJournalBodyDto } from './erasure-journal-body.dto';

const digest = `sha256:${'a'.repeat(64)}`;

describe('ErasureJournalBodyDto (POST internal/account-erasure/replay)', () => {
  it('accepts the exported journal, entries kept', async () => {
    const out = await parseBody(ErasureJournalBodyDto, {
      completed: [{ digest, requestedAt: '2026-12-01T10:00:00.000Z' }],
      pending: [{ subjectId: 'user-1', requestedAt: '2026-12-02T10:00:00.000Z' }],
    });
    expect(out.completed).toEqual([{ digest, requestedAt: '2026-12-01T10:00:00.000Z' }]);
    expect(out.pending).toHaveLength(1);
  });

  it('refuses a stray key at the top and inside an entry', async () => {
    await expect(
      parseBody(ErasureJournalBodyDto, { completed: [], pending: [], x: 1 })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(ErasureJournalBodyDto, {
        completed: [{ digest, requestedAt: 't', extra: 1 }],
        pending: [],
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('leaves a wrong shape to parseErasureJournal and bounds an opaque string', async () => {
    await expect(parseBody(ErasureJournalBodyDto, { completed: 'no' })).resolves.toBeDefined();
    await expect(
      parseBody(ErasureJournalBodyDto, {
        pending: [{ subjectId: 'x'.repeat(257), requestedAt: 't' }],
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
