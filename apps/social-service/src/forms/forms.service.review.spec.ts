import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FormsService } from './forms.service';

/**
 * A MANAGER'S REVIEW OF AN ANSWER (G-REVIEW): the service writes it only after the answers-reader
 * gate, never on an anonymous form, never on another form's answer, writes ONLY the keys sent in one
 * statement (no read-merge-write), and never on a row whose account changed since the read.
 */
describe('FormsService.reviewSubmission', () => {
  function makeService(opts: {
    form?: Record<string, unknown>;
    row?: Record<string, unknown> | null;
    deny?: boolean;
    affected?: boolean;
  }) {
    const query = jest.fn(() =>
      Promise.resolve([
        opts.affected === false
          ? []
          : [{ reviewStatus: 'shortlisted', reviewNote: 'asked twice', reviewedAt: new Date() }],
        opts.affected === false ? 0 : 1,
      ])
    );
    const findOne = jest.fn(() =>
      Promise.resolve(opts.row === undefined ? { id: 's1', userId: 'u1' } : opts.row)
    );
    const service: any = Object.create(FormsService.prototype);
    service.logger = { debug: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    service.submissionRepo = { findOne, manager: { query } };
    service.assertFormAnswersReader = jest.fn(() =>
      opts.deny
        ? Promise.reject(new ForbiddenException())
        : Promise.resolve({ id: 'f1', anonymous: false, ...opts.form })
    );
    return { service: service as FormsService, query, findOne };
  }

  it('refuses a non-manager and writes nothing', async () => {
    const { service, query } = makeService({ deny: true });
    await expect(
      service.reviewSubmission('f1', 's1', 'stranger', false, { status: 'accepted' })
    ).rejects.toThrow(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses an anonymous form with its typed 409 and writes nothing', async () => {
    const { service, query } = makeService({ form: { anonymous: true } });
    await expect(
      service.reviewSubmission('f1', 's1', 'm1', false, { status: 'accepted' })
    ).rejects.toThrow(ConflictException);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses an answer that is not on this form', async () => {
    const { service, query, findOne } = makeService({ row: null });
    await expect(
      service.reviewSubmission('f1', 's1', 'm1', false, { status: 'accepted' })
    ).rejects.toThrow(NotFoundException);
    expect(findOne).toHaveBeenCalledWith({ where: { id: 's1', formId: 'f1' } });
    expect(query).not.toHaveBeenCalled();
  });

  it('writes the status alone: the note column is not in the statement', async () => {
    const { service, query } = makeService({});
    const out = await service.reviewSubmission('f1', 's1', 'm1', false, { status: 'shortlisted' });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('"reviewStatus" = $1::varchar');
    expect(sql).not.toContain('"reviewNote" =');
    expect(sql).toContain('"reviewedBy"');
    expect(params).toContain('m1');
    expect(out).toMatchObject({ reviewStatus: 'shortlisted' });
  });

  it('writes the note alone: the status column is not in the statement', async () => {
    const { service, query } = makeService({});
    await service.reviewSubmission('f1', 's1', 'm1', false, { note: 'call back' });
    const [sql] = query.mock.calls[0] as unknown as [string];
    expect(sql).toContain('"reviewNote" = $1::text');
    expect(sql).not.toContain('"reviewStatus" =');
  });

  it('pins the row to the account it read, so an erasure in between writes nothing', async () => {
    const { service, query } = makeService({});
    await service.reviewSubmission('f1', 's1', 'm1', false, { status: 'accepted' });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/"userId" IS NOT DISTINCT FROM \$\d+::varchar/);
    expect(params).toContain('u1');
  });

  it('refuses with a typed 409 when the row changed between the read and the write', async () => {
    const { service } = makeService({ affected: false });
    await expect(
      service.reviewSubmission('f1', 's1', 'm1', false, { status: 'accepted' })
    ).rejects.toThrow(ConflictException);
  });

  it('empties the reviewer and the date in the same statement when both parts end empty', async () => {
    const { service, query } = makeService({});
    await service.reviewSubmission('f1', 's1', 'm1', false, { status: null, note: null });
    const [sql] = query.mock.calls[0] as unknown as [string];
    expect(sql).toMatch(/"reviewedBy" = CASE WHEN \(.* IS NULL AND .* IS NULL\) THEN NULL/);
    expect(sql).toMatch(/"reviewedAt" = CASE WHEN .* THEN NULL ELSE now\(\)/);
  });
});
