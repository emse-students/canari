import { BadRequestException, ConflictException } from '@nestjs/common';
import { MediaReclaimController } from './media-reclaim.controller';

/** The on-demand runs never get around a job's switch. */
function build() {
  const outbox = {
    drainNow: jest.fn().mockResolvedValue({}),
    reclaimNow: jest.fn().mockResolvedValue({}),
  };
  return { controller: new MediaReclaimController(outbox as never), outbox };
}

const saved = {
  outbox: process.env.MEDIA_DELETE_OUTBOX_APPLY,
  reclaim: process.env.MEDIA_RECLAIM_APPLY,
};

beforeAll(() => {
  process.env.INTERNAL_SECRET = 'job-secret';
});

afterEach(() => {
  delete process.env.MEDIA_DELETE_OUTBOX_APPLY;
  delete process.env.MEDIA_RECLAIM_APPLY;
});

afterAll(() => {
  if (saved.outbox !== undefined) process.env.MEDIA_DELETE_OUTBOX_APPLY = saved.outbox;
  if (saved.reclaim !== undefined) process.env.MEDIA_RECLAIM_APPLY = saved.reclaim;
});

describe.each([
  ['drain', 'drainNow', 'MEDIA_DELETE_OUTBOX_APPLY'],
  ['reclaim', 'reclaimNow', 'MEDIA_RECLAIM_APPLY'],
] as const)('%s on demand', (route, job, variable) => {
  it('is a dry run by default, and an apply is ignored while its switch is off', async () => {
    const { controller, outbox } = build();
    await controller[route](undefined, 'job-secret');
    await controller[route]({ apply: true }, 'job-secret');
    expect(outbox[job].mock.calls.map((c) => c[0])).toEqual([false, false]);
  });

  it('applies only when asked AND its own switch is 1', async () => {
    const { controller, outbox } = build();
    process.env[variable] = '1';
    await controller[route]({}, 'job-secret');
    await controller[route]({ apply: true }, 'job-secret');
    expect(outbox[job].mock.calls.map((c) => c[0])).toEqual([false, true]);
  });

  it('only the boolean true asks for an apply', async () => {
    const { controller, outbox } = build();
    process.env[variable] = '1';
    await controller[route]({ apply: 'true' }, 'job-secret');
    await controller[route]({ apply: 1 }, 'job-secret');
    await controller[route](undefined, 'job-secret');
    expect(outbox[job].mock.calls.map((c) => c[0])).toEqual([false, false, false]);
  });

  it.each(['true', '0', ''])('only the value 1 turns the switch on, not "%s"', async (value) => {
    const { controller, outbox } = build();
    process.env[variable] = value;
    await controller[route]({ apply: true }, 'job-secret');
    expect(outbox[job].mock.calls.map((c) => c[0])).toEqual([false]);
  });

  it('refuses a wrong secret, and answers 409 while the job runs', async () => {
    const { controller, outbox } = build();
    await expect(controller[route]({}, 'nope')).rejects.toBeDefined();
    expect(outbox[job]).not.toHaveBeenCalled();
    outbox[job].mockResolvedValue(null);
    await expect(controller[route]({}, 'job-secret')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('the drain cursor on demand', () => {
  it("passes the caller's own cursor (the top when absent) and refuses anything else", async () => {
    const { controller, outbox } = build();
    const id = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    await controller.drain({}, 'job-secret');
    await controller.drain({ after: id }, 'job-secret');
    expect(outbox.drainNow.mock.calls.map((c) => c[1])).toEqual([null, id.toLowerCase()]);
    await expect(controller.drain({ after: 'x' }, 'job-secret')).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(outbox.drainNow).toHaveBeenCalledTimes(2);
  });
});
