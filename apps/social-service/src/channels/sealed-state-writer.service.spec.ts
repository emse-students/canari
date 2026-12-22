import { HttpException } from '@nestjs/common';
import {
  SealedStateWriterService,
  isSealedStateWriterEnabled,
} from './sealed-state-writer.service';
import type { SealedStateRecord } from './entities/sealed-state-record.entity';
import type { Repository } from 'typeorm';

/**
 * The parts of the sealed state writer that need no database (sealed-names, slice E1b): the deploy
 * switch and the body checks, both of which must refuse BEFORE anything is read or written. The
 * rest is `sealed-state-writer.integration.spec.ts`, against a real PostgreSQL.
 */
function makeService() {
  const touched = jest.fn();
  const manager = new Proxy({}, { get: () => touched });
  const repo = { manager } as unknown as Repository<SealedStateRecord>;
  return {
    service: new SealedStateWriterService(repo, { publishChannelEvent: jest.fn() } as never),
    touched,
  };
}

const OK = {
  kind: 'community' as const,
  counter: 1,
  sessionId: 's',
  basedOnPlainRev: 0,
  originHint: 'authored' as const,
  nonce: Buffer.alloc(12).toString('base64'),
  ciphertext: Buffer.alloc(8).toString('base64'),
  signature: Buffer.alloc(64).toString('base64'),
};

const statusOf = async (call: Promise<unknown>) =>
  call.then(
    () => 200,
    (e: HttpException) => e.getStatus()
  );

describe('SealedStateWriterService - what is refused before the database is touched', () => {
  afterEach(() => {
    delete process.env.SEALED_STATE_WRITER_ENABLED;
  });

  it('the switch is exactly the string true', () => {
    for (const [value, on] of [
      [undefined, false],
      ['false', false],
      ['1', false],
      ['TRUE', false],
      ['true', true],
    ] as const) {
      if (value === undefined) delete process.env.SEALED_STATE_WRITER_ENABLED;
      else process.env.SEALED_STATE_WRITER_ENABLED = value;
      expect(isSealedStateWriterEnabled()).toBe(on);
    }
  });

  it('answers 503 on the PUT and the confirm while it is off, touching nothing', async () => {
    // MUTATION: dropping requireSwitch lets a write through on an estate where it is off.
    const { service, touched } = makeService();
    expect(await statusOf(service.put('w', 'u', OK))).toBe(503);
    expect(await statusOf(service.confirm('w', 'u', { kind: 'community', sessionId: 's' }))).toBe(
      503
    );
    expect(touched).not.toHaveBeenCalled();
  });

  it('answers 400 on a malformed body, touching nothing', async () => {
    process.env.SEALED_STATE_WRITER_ENABLED = 'true';
    const { service, touched } = makeService();
    for (const bad of [
      { ...OK, counter: 0 },
      { ...OK, kind: 'x' },
      { ...OK, nonce: 'AAAA' },
    ]) {
      expect(await statusOf(service.put('w', 'u', bad as never))).toBe(400);
    }
    expect(await statusOf(service.confirm('w', 'u', { kind: 'salon', sessionId: 's' }))).toBe(400);
    expect(touched).not.toHaveBeenCalled();
  });
});

describe('SealedStateWriterService.sweepOnce - what it counts', () => {
  it('counts a record as erased only when its UPDATE moved a row', async () => {
    const answers = [
      [{ id: 'aaaaaaaa-1' }, { id: 'bbbbbbbb-2' }], // due
      [[{ id: 'aaaaaaaa-1' }], 1], // the first UPDATE moved a row
      [[], 0], // the second was re-sealed or deleted since the SELECT: it moved nothing
      [[], 0], // pending DELETE
    ];
    const manager = { query: jest.fn(() => Promise.resolve(answers.shift())) };
    const service = new SealedStateWriterService(
      {
        manager,
      } as unknown as Repository<SealedStateRecord>,
      { publishChannelEvent: jest.fn() } as never
    );
    expect(await service.sweepOnce()).toEqual({ erasedMinter: 1, abandonedPending: 0 });
  });
});
