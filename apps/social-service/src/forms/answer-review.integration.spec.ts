/**
 * THE REVIEW STATEMENT AGAINST A REAL PostgreSQL (G-REVIEW): the casts and the CASE of the single
 * UPDATE `FormsService.reviewSubmission` writes, which only the database proves.
 *
 * - a status written alone leaves the note, and the other way round (no lost write);
 * - emptying both parts clears the reviewer and the date;
 * - a row whose account changed since it was read (the erasure anonymised it) is not written.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files; everything happens in a
 * throwaway schema, dropped at the end.
 */
import { Client } from 'pg';
import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';
import { FormSeatHold } from './entities/form-seat-hold.entity';
import { FormReminder } from './entities/form-reminder.entity';
import { OpeningReminder } from '../openings/entities/opening-reminder.entity';
import { FormRespondent } from './entities/form-respondent.entity';
import { PurchaseRecord } from '../users/entities/purchase-record.entity';
import { FormsService } from './forms.service';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('reviewing an answer against PostgreSQL', () => {
  const schema = `review_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let formId: string;
  let service: FormsService;

  const answer = async (userId: string | null) =>
    (
      await ds
        .getRepository(Submission)
        .save(
          ds
            .getRepository(Submission)
            .create({ formId, userId, answers: {} } as Partial<Submission>)
        )
    ).id;
  const row = async (id: string) =>
    (await ds.getRepository(Submission).findOneByOrFail({ id })) as Submission;

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        Form,
        Submission,
        FormSeatHold,
        FormReminder,
        OpeningReminder,
        FormRespondent,
        PurchaseRecord,
      ],
      synchronize: true,
      extra: { options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    const forms = ds.getRepository(Form);
    formId = (
      await forms.save(
        forms.create({
          ownerId: 'owner',
          title: 'review',
          basePrice: 0,
          currency: 'eur',
          requiresPayment: false,
          allowMultipleSubmissions: true,
          anonymous: false,
          items: [],
        } as Partial<Form>)
      )
    ).id;
    const svc: any = Object.create(FormsService.prototype);
    svc.logger = { debug: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    svc.submissionRepo = ds.getRepository(Submission);
    svc.assertFormAnswersReader = () => Promise.resolve({ id: formId, anonymous: false });
    service = svc;
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('writes a status alone and a note alone without erasing the other', async () => {
    const id = await answer('u1');
    await service.reviewSubmission(formId, id, 'm1', false, { note: 'call back' });
    await service.reviewSubmission(formId, id, 'm2', false, { status: 'shortlisted' });
    const stored = await row(id);
    expect(stored.reviewNote).toBe('call back');
    expect(stored.reviewStatus).toBe('shortlisted');
    expect(stored.reviewedBy).toBe('m2');
    expect(stored.reviewedAt).toBeInstanceOf(Date);
  });

  it('two concurrent writes of the two parts keep both', async () => {
    const id = await answer('u2');
    await Promise.all([
      service.reviewSubmission(formId, id, 'm1', false, { status: 'accepted' }),
      service.reviewSubmission(formId, id, 'm2', false, { note: 'strong' }),
    ]);
    const stored = await row(id);
    expect([stored.reviewStatus, stored.reviewNote]).toEqual(['accepted', 'strong']);
  });

  it('clears the reviewer and the date when both parts end empty', async () => {
    const id = await answer('u3');
    await service.reviewSubmission(formId, id, 'm1', false, { status: 'rejected', note: 'no' });
    await service.reviewSubmission(formId, id, 'm1', false, { status: null, note: null });
    const stored = await row(id);
    expect([stored.reviewStatus, stored.reviewNote, stored.reviewedBy, stored.reviewedAt]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('writes nothing on a seat whose account was erased between the read and the write', async () => {
    const id = await answer('u4');
    // The read sees the account; the erasure anonymises the row before the write.
    const realFind = ds.getRepository(Submission).findOne.bind(ds.getRepository(Submission));
    (service as any).submissionRepo = {
      manager: ds.manager,
      findOne: async (opts: any) => {
        const found = await realFind(opts);
        await ds.query(`UPDATE submissions SET "userId" = NULL WHERE id = $1`, [id]);
        return found;
      },
    };
    await expect(
      service.reviewSubmission(formId, id, 'm1', false, { note: 'late' })
    ).rejects.toThrow(ConflictException);
    expect((await row(id)).reviewNote).toBeNull();
  });
});
