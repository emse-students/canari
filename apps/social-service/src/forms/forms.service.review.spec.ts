import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FormsService } from './forms.service';

/**
 * A MANAGER'S REVIEW OF AN ANSWER (G-REVIEW): the service writes it only after the answers-reader
 * gate, never on an anonymous form, never on another form's answer, and says who and when.
 */
describe('FormsService.reviewSubmission', () => {
  function makeService(opts: {
    form?: Record<string, unknown>;
    row?: Record<string, unknown> | null;
    deny?: boolean;
  }) {
    const update = jest.fn(() => Promise.resolve());
    const findOne = jest.fn(() =>
      Promise.resolve(
        opts.row === undefined ? { id: 's1', reviewStatus: null, reviewNote: null } : opts.row
      )
    );
    const service: any = Object.create(FormsService.prototype);
    service.logger = { debug: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    service.submissionRepo = { findOne, update };
    service.assertFormAnswersReader = jest.fn(() =>
      opts.deny
        ? Promise.reject(new ForbiddenException())
        : Promise.resolve({ id: 'f1', anonymous: false, ...opts.form })
    );
    return { service: service as FormsService, update, findOne };
  }

  it('refuses a non-manager and writes nothing', async () => {
    const { service, update } = makeService({ deny: true });
    await expect(
      service.reviewSubmission('f1', 's1', 'stranger', false, { status: 'accepted' })
    ).rejects.toThrow(ForbiddenException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses an anonymous form with its typed 409 and writes nothing', async () => {
    const { service, update } = makeService({ form: { anonymous: true } });
    await expect(
      service.reviewSubmission('f1', 's1', 'm1', false, { status: 'accepted' })
    ).rejects.toThrow(ConflictException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses an answer that is not on this form', async () => {
    const { service, update, findOne } = makeService({ row: null });
    await expect(
      service.reviewSubmission('f1', 's1', 'm1', false, { status: 'accepted' })
    ).rejects.toThrow(NotFoundException);
    expect(findOne).toHaveBeenCalledWith({ where: { id: 's1', formId: 'f1' } });
    expect(update).not.toHaveBeenCalled();
  });

  it('writes the status with who and when, keeping the note it was not given', async () => {
    const { service, update } = makeService({
      row: { id: 's1', reviewStatus: null, reviewNote: 'asked twice' },
    });
    const out = await service.reviewSubmission('f1', 's1', 'm1', false, { status: 'shortlisted' });
    expect(update).toHaveBeenCalledWith(
      { id: 's1', formId: 'f1' },
      expect.objectContaining({
        reviewStatus: 'shortlisted',
        reviewNote: 'asked twice',
        reviewedBy: 'm1',
        reviewedAt: expect.any(Date),
      })
    );
    expect(out).toMatchObject({ reviewStatus: 'shortlisted', reviewNote: 'asked twice' });
  });

  it('clearing both parts leaves no reviewer and no date', async () => {
    const { service, update } = makeService({
      row: { id: 's1', reviewStatus: 'accepted', reviewNote: 'ok' },
    });
    const out = await service.reviewSubmission('f1', 's1', 'm1', false, {
      status: null,
      note: null,
    });
    expect(update).toHaveBeenCalledWith(
      { id: 's1', formId: 'f1' },
      { reviewStatus: null, reviewNote: null, reviewedBy: null, reviewedAt: null }
    );
    expect(out.reviewedAt).toBeNull();
  });
});
