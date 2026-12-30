import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CanaquizService } from './canaquiz.service';
import {
  CANAQUIZ_ASSOCIATION_NOT_YOURS,
  CANAQUIZ_REVISION_CONFLICT,
  CANAQUIZ_REWRITE_OWNER_ONLY,
} from './canaquiz.constants';

const ASSO = '00000000-0000-4000-8000-0000000000a1';
const ok = {
  kind: 'true_false',
  prompt: 'Is the sky blue?',
  points: 1000,
  timeLimitSec: null,
  config: { correct: true },
};

function build(
  over: { mayAct?: boolean; quiz?: Record<string, unknown> | null; affected?: number } = {}
) {
  const quiz =
    over.quiz === undefined
      ? { id: 'q1', ownerId: 'owner', associationId: null, revision: 1 }
      : over.quiz;
  const mayAct = jest.fn().mockResolvedValue(over.mayAct ?? false);
  const execute = jest.fn().mockResolvedValue({ affected: over.affected ?? 1 });
  const qb = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute,
  };
  const quizRepo = {
    findOne: jest.fn().mockResolvedValue(quiz),
    find: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue(undefined),
    create: jest.fn((v) => v),
    save: jest.fn(async (v) => ({ id: 'new', revision: 1, ...v })),
    createQueryBuilder: jest.fn(() => qb),
    findOneOrFail: jest.fn().mockResolvedValue({ ...quiz, revision: 2 }),
  };
  const qRepo = { delete: jest.fn(), insert: jest.fn(), find: jest.fn().mockResolvedValue([]) };
  const manager = {
    getRepository: (e: { name: string }) => (e.name === 'Quiz' ? quizRepo : qRepo),
  };
  const ds = { transaction: (fn: (m: unknown) => unknown) => fn(manager) };
  const images = {
    claimForSave: jest.fn().mockResolvedValue([]),
    bindToQuiz: jest.fn().mockResolvedValue(undefined),
    releaseUncited: jest.fn().mockResolvedValue(undefined),
    upload: jest.fn().mockResolvedValue({ imageUrl: '/api/media/public/x' }),
  };
  const assoc = { mayAct, associationsWhereUserHasFlag: jest.fn().mockResolvedValue([]) };
  const service = new CanaquizService(
    quizRepo as never,
    qRepo as never,
    ds as never,
    assoc as never,
    images as never
  );
  return { service, mayAct, quizRepo, qRepo, execute, assoc, images };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { getResponse: () => { code?: string; reason?: string } }).getResponse();
  }
  return null;
};

describe('CanaquizService authority (the forms authority, reused)', () => {
  it('creates a personal quiz for anyone, writing its questions in order', async () => {
    const { service, qRepo } = build();
    const view = await service.create('u1', { title: ' Quiz ', questions: [ok, ok] });
    expect(view.title).toBe('Quiz');
    expect(qRepo.insert).toHaveBeenCalledWith([
      expect.objectContaining({ position: 0 }),
      expect.objectContaining({ position: 1 }),
    ]);
  });

  it('refuses an association quiz to a member who does not manage its forms', async () => {
    const { service, mayAct } = build({ mayAct: false });
    const body = await codeOf(
      service.create('u1', { title: 'T', questions: [], associationId: ASSO })
    );
    expect(body?.code).toBe(CANAQUIZ_ASSOCIATION_NOT_YOURS);
    expect(mayAct).toHaveBeenCalledWith('u1', ASSO, expect.any(Number));
  });

  it('refuses a bad title and a bad question with a typed reason, before any write', async () => {
    const { service, quizRepo } = build();
    expect((await codeOf(service.create('u1', { title: '  ', questions: [] })))?.reason).toBe(
      'title_required'
    );
    expect(
      (await codeOf(service.create('u1', { title: 'T', questions: [{ kind: 'x' }] })))?.reason
    ).toBe('kind_unknown');
    expect(quizRepo.save).not.toHaveBeenCalled();
  });

  it('lets only the personal owner rewrite, and never a regulator', async () => {
    const { service } = build();
    // A stranger probing an id learns nothing: 404, never the typed 403.
    await expect(
      service.update('q1', 'stranger', { title: 'T', questions: [], revision: 1 })
    ).rejects.toBeInstanceOf(NotFoundException);
    // A platform admin manages the quiz (may delete it) but never rewrites it: the typed 403.
    expect(
      (
        await codeOf(
          service.update('q1', 'admin', { title: 'T', questions: [], revision: 1 }, true)
        )
      )?.code
    ).toBe(CANAQUIZ_REWRITE_OWNER_ONLY);
    await expect(
      service.update('q1', 'owner', { title: 'T', questions: [], revision: 1 })
    ).resolves.toMatchObject({
      revision: 2,
    });
  });

  it('answers a stale revision with a typed 409 and rewrites no question', async () => {
    const { service, qRepo } = build({ affected: 0 });
    await expect(
      service.update('q1', 'owner', { title: 'T', questions: [ok], revision: 1 })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(qRepo.delete).not.toHaveBeenCalled();
    const { service: s2 } = build({ affected: 0 });
    expect(
      (await codeOf(s2.update('q1', 'owner', { title: 'T', questions: [], revision: 1 })))?.code
    ).toBe(CANAQUIZ_REVISION_CONFLICT);
  });

  it('refuses an update that names no revision', async () => {
    const { service } = build();
    expect(
      (await codeOf(service.update('q1', 'owner', { title: 'T', questions: [] })))?.reason
    ).toBe('config_invalid');
  });

  it('shows a quiz only to who manages it, and answers a stranger as if it did not exist', async () => {
    const { service } = build();
    await expect(service.get('q1', 'stranger', false)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.get('q1', 'owner', false)).resolves.toMatchObject({ id: 'q1' });
    // The read carries the correct answers: an UNSEATED platform admin does not pass (owner,
    // 2026-12-24), while it still retires a quiz as a regulator.
    await expect(service.get('q1', 'admin', true)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove('q1', 'admin', true)).resolves.toBeUndefined();
  });

  it('answers 404 for a retired or unknown quiz', async () => {
    const { service } = build({ quiz: null });
    await expect(service.get('q1', 'owner', false)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove('q1', 'owner', false)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('retires a quiz by a soft delete only the manager may do', async () => {
    const { service, quizRepo } = build();
    await expect(service.remove('q1', 'stranger', false)).rejects.toBeInstanceOf(NotFoundException);
    await service.remove('q1', 'owner', false);
    expect(quizRepo.update).toHaveBeenCalledWith({ id: 'q1' }, { deletedAt: expect.any(Date) });
  });

  it('asks the association flag through mayAct for an association quiz (a Forbidden otherwise)', async () => {
    const { service, mayAct } = build({
      quiz: { id: 'q1', ownerId: 'owner', associationId: ASSO, revision: 1 },
      mayAct: false,
    });
    // A member without the flag manages nothing: 404, not 403.
    await expect(
      service.update('q1', 'owner', { title: 'T', questions: [], revision: 1 })
    ).rejects.toBeInstanceOf(NotFoundException);
    // A parent BDE holds the flag over the governing chain, but not as the organiser's own member.
    mayAct.mockImplementation(async (...a: unknown[]) => {
      const opts = a[3] as { withoutGoverningBde?: boolean } | undefined;
      return !opts?.withoutGoverningBde;
    });
    await expect(
      service.update('q1', 'owner', { title: 'T', questions: [], revision: 1 })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(mayAct).toHaveBeenCalledWith('owner', ASSO, expect.any(Number), {
      withoutGoverningBde: true,
    });
  });
});

describe('CanaquizService question images (owner, 2026-12-29)', () => {
  const IMG = '0b6a6d3e-1c2f-4a55-9a1e-3f4d5c6b7a89';
  const withImage = {
    ...ok,
    config: { correct: true, imageUrl: `/api/media/public/${IMG}`, imageAlt: ' a map ' },
  };
  const file = { buffer: Buffer.from('x'), mimetype: 'image/png' };

  it("claims a create's images as the caller's own unbound uploads, then binds them to the new quiz", async () => {
    const { service, images } = build();
    images.claimForSave.mockResolvedValue([IMG]);
    await service.create('u1', { title: 'Quiz', questions: [withImage] });
    expect(images.claimForSave).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      null,
      'u1'
    );
    expect(images.bindToQuiz).toHaveBeenCalledWith(expect.anything(), [IMG], 'new');
  });

  it('stores the image and its trimmed alternative in the question config', async () => {
    const { service, qRepo } = build();
    await service.create('u1', { title: 'Quiz', questions: [withImage] });
    expect(qRepo.insert).toHaveBeenCalledWith([
      expect.objectContaining({
        config: { correct: true, imageUrl: `/api/media/public/${IMG}`, imageAlt: 'a map' },
      }),
    ]);
  });

  it('refuses a save whose image the images service does not let this quiz claim', async () => {
    const { service, images } = build({ mayAct: true });
    images.claimForSave.mockRejectedValue(
      new ForbiddenException({ code: 'CANAQUIZ_IMAGE_NOT_YOURS' })
    );
    await expect(
      service.update('q1', 'owner', { title: 'Quiz', revision: 1, questions: [withImage] })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(images.releaseUncited).not.toHaveBeenCalled();
  });

  it('releases only the images an edit dropped, once the save committed', async () => {
    const OTHER = '1c7b7e4f-2d3a-4b66-8b2f-4a5e6d7c8b9a';
    const { service, qRepo, images } = build();
    qRepo.find.mockResolvedValue([
      { config: { imageUrl: `/api/media/public/${IMG}` } },
      { config: { imageUrl: `/api/media/public/${OTHER}` } },
    ]);
    await service.update('q1', 'owner', { title: 'Quiz', revision: 1, questions: [withImage] });
    expect(images.claimForSave).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      'q1',
      'owner'
    );
    expect(images.releaseUncited).toHaveBeenCalledWith([OTHER], 'quiz edit');
  });

  it("releases a retired quiz's images with it", async () => {
    const { service, qRepo, images } = build();
    qRepo.find.mockResolvedValue([{ config: { imageUrl: `/api/media/public/${IMG}` } }]);
    await service.remove('q1', 'owner', false);
    expect(images.releaseUncited).toHaveBeenCalledWith([IMG], 'quiz retired');
  });

  it('lets only someone who may rewrite the quiz upload for it', async () => {
    const { service, images } = build();
    // A player (any other member) is answered as for a quiz they do not manage.
    await expect(
      service.uploadImage('q1', file, 'player', false, 'Bearer t')
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(images.upload).not.toHaveBeenCalled();
    await service.uploadImage('q1', file, 'owner', false, 'Bearer t');
    expect(images.upload).toHaveBeenCalledWith('q1', file, 'owner', 'Bearer t');
  });

  it('refuses a platform admin who only regulates the quiz', async () => {
    const { service, images } = build({
      quiz: { id: 'q1', ownerId: 'owner', associationId: ASSO, revision: 1 },
    });
    expect(await codeOf(service.uploadImage('q1', file, 'admin', true, 'Bearer t'))).toMatchObject({
      code: CANAQUIZ_REWRITE_OWNER_ONLY,
    });
    expect(images.upload).not.toHaveBeenCalled();
  });

  it('lets a member upload for a quiz not created yet, as unbound', async () => {
    const { service, images } = build();
    await service.uploadImage(null, file, 'u1', false, 'Bearer t');
    expect(images.upload).toHaveBeenCalledWith(null, file, 'u1', 'Bearer t');
  });
});
