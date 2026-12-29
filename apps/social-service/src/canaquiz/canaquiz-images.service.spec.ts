import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { of } from 'rxjs';
import { CanaquizImagesService } from './canaquiz-images.service';
import { CANAQUIZ_IMAGE_NOT_YOURS } from './canaquiz.constants';

const A = '0b6a6d3e-1c2f-4a55-9a1e-3f4d5c6b7a89';
const B = '1c7b7e4f-2d3a-4b66-8b2f-4a5e6d7c8b9a';
const cite = (id: string) => ({ config: { imageUrl: `/api/media/public/${id}` } });

/**
 * The wiring of a CanaQuiz question image: who may upload, what a save may claim, what a release
 * deletes. The SQL (the claim under its lock, the cited check, the reconciliation) runs against
 * PostgreSQL in `canaquiz-images.integration.spec.ts`.
 */
function build(rows: Array<{ mediaId: string; quizId: string | null; uploaderId: string }> = []) {
  const associations = { uploadPublicImage: jest.fn().mockResolvedValue(A) };
  const http = {
    post: jest.fn().mockReturnValue(of({ data: { deleted: [A], refused: [] } })),
  };
  const images = {
    insert: jest.fn().mockResolvedValue(undefined),
    manager: { transaction: jest.fn() },
  };
  const service = new CanaquizImagesService(http as never, associations as never, images as never);
  const queries: Array<[string, unknown[]]> = [];
  const m = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push([sql, params]);
      if (sql.includes('FROM quiz_question_images WHERE "mediaId" = ANY')) return rows;
      return [];
    }),
  };
  return { service, associations, http, images, m, queries };
}

describe('CanaquizImagesService.upload', () => {
  const file = { buffer: Buffer.from('x'), mimetype: 'image/png' };

  it('stores a public asset owned by the caller and records it as theirs, unbound on a create', async () => {
    const { service, associations, images } = build();
    const out = await service.upload(null, file, 'author', 'Bearer tok');
    // The caller's own token is forwarded, so the media service owns the asset under the author.
    expect(associations.uploadPublicImage).toHaveBeenCalledWith(file, 'Bearer tok', 'content');
    expect(images.insert).toHaveBeenCalledWith({ mediaId: A, quizId: null, uploaderId: 'author' });
    expect(out).toEqual({ imageUrl: `/api/media/public/${A}` });
  });

  it('refuses an upload with no session to forward, before storing anything', async () => {
    const { service, associations } = build();
    await expect(service.upload('q1', file, 'author', undefined)).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(associations.uploadPublicImage).not.toHaveBeenCalled();
  });

  it('deletes a blob whose row could not be written, never leaving an unlisted public asset', async () => {
    const { service, images, http } = build();
    images.insert.mockRejectedValue(new Error('db down'));
    await expect(service.upload('q1', file, 'author', 'Bearer tok')).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
    expect(http.post).toHaveBeenCalledWith(
      expect.stringContaining('public-asset-delete'),
      { mediaIds: [A] },
      expect.anything()
    );
  });
});

describe('CanaquizImagesService.claimForSave', () => {
  it("lets a quiz cite its own image, and binds the caller's unbound upload to it", async () => {
    const { service, m, queries } = build([
      { mediaId: A, quizId: 'q1', uploaderId: 'someone' },
      { mediaId: B, quizId: null, uploaderId: 'author' },
    ]);
    const ids = await service.claimForSave(m as never, [cite(A), cite(B)], 'q1', 'author');
    expect(ids.sort()).toEqual([A, B].sort());
    expect(queries.some(([sql]) => sql.includes('UPDATE quiz_question_images SET "quizId"'))).toBe(
      true
    );
  });

  it("refuses another quiz's image: an id is not a secret", async () => {
    const { service, m } = build([{ mediaId: A, quizId: 'other-quiz', uploaderId: 'author' }]);
    await expect(service.claimForSave(m as never, [cite(A)], 'q1', 'author')).rejects.toMatchObject(
      {
        response: { code: CANAQUIZ_IMAGE_NOT_YOURS },
      }
    );
  });

  it("refuses an unbound upload that is somebody else's", async () => {
    const { service, m } = build([{ mediaId: A, quizId: null, uploaderId: 'someone-else' }]);
    await expect(service.claimForSave(m as never, [cite(A)], null, 'author')).rejects.toMatchObject(
      {
        response: { code: CANAQUIZ_IMAGE_NOT_YOURS },
      }
    );
  });

  it('refuses an id nothing recorded as a quiz image (a logo, a post photo)', async () => {
    const { service, m } = build([]);
    await expect(
      service.claimForSave(m as never, [cite(A)], 'q1', 'author')
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("claims the picture of an answer like a question's, and refuses another quiz's", async () => {
    const answerCite = (id: string) => ({
      config: { answers: [{ text: 'A' }, { text: 'B', imageUrl: `/api/media/public/${id}` }] },
    });
    const own = build([{ mediaId: A, quizId: null, uploaderId: 'author' }]);
    expect(await own.service.claimForSave(own.m as never, [answerCite(A)], 'q1', 'author')).toEqual(
      [A]
    );
    const foreign = build([{ mediaId: A, quizId: 'other-quiz', uploaderId: 'author' }]);
    await expect(
      foreign.service.claimForSave(foreign.m as never, [answerCite(A)], 'q1', 'author')
    ).rejects.toMatchObject({ response: { code: CANAQUIZ_IMAGE_NOT_YOURS } });
  });

  it('touches nothing when no question has an image', async () => {
    const { service, m } = build();
    expect(await service.claimForSave(m as never, [{ config: {} }], 'q1', 'author')).toEqual([]);
    expect(m.query).not.toHaveBeenCalled();
  });
});

describe('CanaquizImagesService.releaseUncited', () => {
  /** Runs the release's transaction against a scripted manager. */
  function run(opts: { row: boolean; cited: boolean; deleted: boolean }) {
    const b = build();
    const m = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('SELECT 1 FROM quiz_question_images')) return opts.row ? [{}] : [];
        if (sql.includes('FROM quiz_questions q JOIN quizzes')) return opts.cited ? [{}] : [];
        return [];
      }),
    };
    b.images.manager.transaction.mockImplementation((fn: (x: unknown) => unknown) => fn(m));
    b.http.post.mockReturnValue(of({ data: { deleted: opts.deleted ? [A] : [], refused: [] } }));
    return { ...b, m };
  }

  it('deletes the blob, then the row, when nothing cites the image', async () => {
    const { service, http, m } = run({ row: true, cited: false, deleted: true });
    await service.releaseUncited([A, A], 'test');
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(m.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM quiz_question_images'),
      [A]
    );
  });

  it('keeps an image a live quiz or a running game still cites', async () => {
    const { service, http, m } = run({ row: true, cited: true, deleted: true });
    await service.releaseUncited([A], 'test');
    expect(http.post).not.toHaveBeenCalled();
    expect(m.query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM quiz_question_images'),
      [A]
    );
  });

  it('never deletes an id that was not recorded as a quiz image (the allowlist)', async () => {
    const { service, http } = run({ row: false, cited: false, deleted: true });
    await service.releaseUncited([A], 'test');
    expect(http.post).not.toHaveBeenCalled();
  });

  it('keeps the row when the media service refused the delete, and never throws', async () => {
    const { service, m } = run({ row: true, cited: false, deleted: false });
    await expect(service.releaseUncited([A], 'test')).resolves.toBeUndefined();
    expect(m.query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM quiz_question_images'),
      [A]
    );
  });

  it('logs and survives a transport failure, for the hourly reconciliation to retry', async () => {
    const { service, images } = build();
    images.manager.transaction.mockRejectedValue(new Error('media down'));
    await expect(service.releaseUncited([A], 'test')).resolves.toBeUndefined();
  });
});
