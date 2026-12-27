/**
 * THE PROMOTION LOOP, by seats (G-SEATS): a head that does not fit the free seats blocks the line, a
 * head larger than the WHOLE capacity never does (it could never fit, the line would be stuck for
 * good) and is skipped with an accusing line, and a head waiting for its seats is only a debug line.
 * A scripted manager stands for the database: what is asserted is the loop's decision.
 */
import { In, Not } from 'typeorm';
import { promoteFromWaitlist } from './waitlist';
import { Form } from './entities/form.entity';
import { Submission } from './entities/submission.entity';

type Waiting = { id: string; seats: number };

function harness(opts: { capacity: number; taken: number; waiting: Waiting[] }) {
  const updated: string[] = [];
  const manager = {
    count: jest.fn(async () => opts.waiting.length),
    findOne: jest.fn(async (entity: unknown) =>
      entity === Form
        ? {
            id: 'f1',
            maxSubmissions: opts.capacity,
            deletedAt: null,
            associationId: null,
            allowOnlinePayment: true,
            allowCashPayment: true,
            cashPaymentExpiryDays: null,
            items: [],
          }
        : null
    ),
    sum: jest.fn(async () => opts.taken),
    query: jest.fn(async () => [{ n: 0 }]),
    find: jest.fn(async (_entity: unknown, q: any) => {
      const seen: string[] = q.where.id ? (q.where.id.value ?? []) : [];
      return opts.waiting
        .filter((w) => !seen.includes(w.id) && !updated.includes(w.id))
        .map((w) => ({
          ...w,
          formId: 'f1',
          userId: null,
          totalPaid: 0,
          paymentMethod: null,
          answers: {},
        }));
    }),
    update: jest.fn(async (_entity: unknown, where: { id: string }) => {
      updated.push(where.id);
      return { affected: 1 };
    }),
  };
  const logger = { log: jest.fn(), debug: jest.fn(), warn: jest.fn() };
  const run = () => promoteFromWaitlist(manager as any, 'f1', 'submit', logger, async () => true);
  return { run, logger, manager };
}

describe('promoteFromWaitlist by seats', () => {
  it('promotes a head that fits and the single answer behind it', async () => {
    const h = harness({
      capacity: 4,
      taken: 0,
      waiting: [
        { id: 'a-head', seats: 3 },
        { id: 'b-tail', seats: 1 },
      ],
    });
    const promoted = await h.run();
    expect(promoted.map((p) => p.submissionId)).toEqual(['a-head', 'b-tail']);
  });

  it('a head that needs more than the free seats blocks the line, quietly (debug), nobody behind is promoted', async () => {
    const h = harness({
      capacity: 4,
      taken: 3,
      waiting: [
        { id: 'a-head', seats: 3 },
        { id: 'b-tail', seats: 1 },
      ],
    });
    expect(await h.run()).toEqual([]);
    expect(h.logger.debug).toHaveBeenCalledWith(expect.stringContaining('list BLOCKED at a-head'));
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('a head larger than the whole capacity is skipped with a warning, and the line goes on', async () => {
    const h = harness({
      capacity: 4,
      taken: 0,
      waiting: [
        { id: 'a-huge', seats: 6 },
        { id: 'b-tail', seats: 1 },
      ],
    });
    const promoted = await h.run();
    expect(promoted.map((p) => p.submissionId)).toEqual(['b-tail']);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('more than the whole capacity 4')
    );
  });

  it('keeps Not(In()) as the way a skipped row is left out of the next read', () => {
    // The scripted manager reads the id list from the operator: pin its shape.
    expect((Not(In(['x'])) as any).value).toEqual(['x']);
    expect(Submission).toBeDefined();
  });
});
