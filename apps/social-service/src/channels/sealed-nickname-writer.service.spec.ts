import { HttpException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { SealedNicknameRecord } from './entities/sealed-nickname-record.entity';
import {
  SealedNicknameWriterService,
  isSealedNicknameWriterEnabled,
} from './sealed-nickname-writer.service';

/**
 * The parts of the sealed nickname writer that need no database (sealed-names, nicknames N2): the
 * deploy switch and the body checks, which must refuse BEFORE anything is read or written. The rest
 * is `sealed-nickname-writer.integration.spec.ts`, against a real PostgreSQL.
 */
function makeService(query: jest.Mock = jest.fn()) {
  const touched = jest.fn();
  const manager = new Proxy({ query }, { get: (t, k) => (k === 'query' ? query : touched) });
  const repo = { manager } as unknown as Repository<SealedNicknameRecord>;
  return {
    service: new SealedNicknameWriterService(repo, { publishChannelEvent: jest.fn() } as never),
    touched,
  };
}

const MEMBER = '00000000-0000-4000-8000-0000000000a1';
const OK = {
  memberId: MEMBER,
  counter: 1,
  sessionId: 's',
  basedOnPlainRev: 0,
  isReset: false,
  nonce: Buffer.alloc(12).toString('base64'),
  ciphertext: Buffer.alloc(8).toString('base64'),
  signature: Buffer.alloc(64).toString('base64'),
};

const statusOf = async (call: Promise<unknown>) =>
  call.then(
    () => 200,
    (e: HttpException) => e.getStatus()
  );

describe('SealedNicknameWriterService - what is refused before the database is touched', () => {
  afterEach(() => {
    delete process.env.SEALED_NICKNAME_WRITER_ENABLED;
  });

  it('the switch is exactly the string true, and is not the names switch', () => {
    for (const [value, on] of [
      [undefined, false],
      ['false', false],
      ['1', false],
      ['TRUE', false],
      ['true', true],
    ] as const) {
      if (value === undefined) delete process.env.SEALED_NICKNAME_WRITER_ENABLED;
      else process.env.SEALED_NICKNAME_WRITER_ENABLED = value;
      expect(isSealedNicknameWriterEnabled()).toBe(on);
    }
    process.env.SEALED_STATE_WRITER_ENABLED = 'true';
    delete process.env.SEALED_NICKNAME_WRITER_ENABLED;
    expect(isSealedNicknameWriterEnabled()).toBe(false);
    delete process.env.SEALED_STATE_WRITER_ENABLED;
  });

  it('answers 503 on the PUT and the confirm while it is off, touching nothing', async () => {
    // MUTATION: dropping requireSwitch lets a write through on an estate where it is off.
    const { service, touched } = makeService();
    expect(await statusOf(service.put('w', 'u', OK))).toBe(503);
    expect(await statusOf(service.confirm('w', 'u', { memberId: MEMBER, sessionId: 's' }))).toBe(
      503
    );
    expect(touched).not.toHaveBeenCalled();
  });

  it('answers 400 on a malformed body, touching nothing', async () => {
    process.env.SEALED_NICKNAME_WRITER_ENABLED = 'true';
    const { service, touched } = makeService();
    for (const bad of [
      { ...OK, counter: 0 },
      { ...OK, memberId: 'not-a-uuid' },
      { ...OK, isReset: 'no' },
      { ...OK, nonce: 'AAAA' },
      { ...OK, ciphertext: Buffer.alloc(1025).toString('base64') },
      { ...OK, signature: Buffer.alloc(63).toString('base64') },
    ]) {
      expect(await statusOf(service.put('w', 'u', bad as never))).toBe(400);
    }
    expect(await statusOf(service.confirm('w', 'u', { memberId: 'x', sessionId: 's' }))).toBe(400);
    // A targeted list names its member as a uuid, refused before the database is touched.
    expect(await statusOf(service.list('w', 'u', 'not-a-uuid'))).toBe(400);
    expect(touched).not.toHaveBeenCalled();
  });
});

describe('SealedNicknameWriterService.put racing a member deletion', () => {
  it('answers the typed 404 when the INSERT hits a foreign-key violation', async () => {
    // MUTATION: dropping the 23503 catch turns the race into an untyped 500.
    process.env.SEALED_NICKNAME_WRITER_ENABLED = 'true';
    const query = jest.fn().mockRejectedValue({ driverError: { code: '23503' } });
    const { service } = makeService(query);
    jest.spyOn(service as never, 'requireWriter').mockResolvedValue(undefined as never);
    const err = await service.put('w', 'u', OK as never).catch((e: HttpException) => e);
    expect((err as HttpException).getStatus()).toBe(404);
    expect(((err as HttpException).getResponse() as { code: string }).code).toBe(
      'NICKNAME_TARGET_NOT_MEMBER'
    );
  });

  it('rethrows any other database failure untouched', async () => {
    process.env.SEALED_NICKNAME_WRITER_ENABLED = 'true';
    const boom = new Error('boom');
    const { service } = makeService(jest.fn().mockRejectedValue(boom));
    jest.spyOn(service as never, 'requireWriter').mockResolvedValue(undefined as never);
    await expect(service.put('w', 'u', OK as never)).rejects.toBe(boom);
  });
});

describe('SealedNicknameWriterService.sweepOnce', () => {
  it('counts what the DELETE returned and deletes only pending rows', async () => {
    const query = jest.fn(async () => [[{ id: 'aaaaaaaa-1' }, { id: 'bbbbbbbb-2' }], 2]);
    const { service } = makeService(query);
    expect(await service.sweepOnce()).toEqual({ abandonedPending: 2 });
    const sql = String((query.mock.calls[0] as unknown[])[0]);
    // MUTATION: dropping the status filter would delete served records.
    expect(sql).toContain(`"status" = 'pending'`);
  });
});
