/// <reference types="jest" />

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException, Logger, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import {
  CANAQUIZ_CHARACTER_INVALID,
  CHARACTER_FIELDS,
  CHARACTER_REASONS,
  CHARACTER_SIZES,
  validateCharacter,
  type CanaquizCharacter,
} from './canaquiz-character';
import { CanaquizCharacterController } from './canaquiz-character.controller';
import { CanaquizCharacterStore } from './canaquiz-character.store';
import type { CanaquizCharacterRow } from './entities/canaquiz-character.entity';
import type { Repository } from 'typeorm';
import type { UsersService } from './users.service';

const contractDir = join(__dirname, '..', '..', '..', '..', 'libs', 'contracts');
const read = (name: string) => JSON.parse(readFileSync(join(contractDir, name), 'utf8'));
const CONTRACT = read('canaquiz-character.json');
const CASES: {
  name: string;
  spec: unknown;
  ok?: boolean;
  reason?: string;
  field?: string | null;
}[] = read('canaquiz-character.cases.json').cases;

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const ZERO: CanaquizCharacter = {
  skin: 0,
  hair: 0,
  hairColor: 0,
  hat: 0,
  outfit: 0,
  outfitColor: 0,
  accessory: 0,
};

describe('canaquiz character catalogue', () => {
  it('equals libs/contracts/canaquiz-character.json, the picker reads the same file', () => {
    expect({ ...CHARACTER_SIZES }).toEqual(CONTRACT.sizes);
    expect([...CHARACTER_FIELDS]).toEqual(CONTRACT.fields);
    expect(CANAQUIZ_CHARACTER_INVALID).toBe(CONTRACT.codes.invalid);
    expect([...CHARACTER_REASONS]).toEqual(CONTRACT.reasons);
  });

  it.each(CASES)('judges "$name" as the shared cases say', (c) => {
    const verdict = validateCharacter(c.spec);
    const expected = c.ok
      ? { ok: true, character: c.spec }
      : { ok: false, refusal: { reason: c.reason, field: c.field } };
    expect(verdict).toEqual(expected);
  });
});

/** An in-memory stand-in for the store; the real one is a repository over `canaquiz_characters`. */
function fakeStore() {
  const rows = new Map<string, CanaquizCharacter>();
  return {
    rows,
    read: jest.fn(async (ids: readonly string[]) => {
      const out = new Map<string, CanaquizCharacter>();
      for (const id of ids) if (rows.has(id)) out.set(id, rows.get(id)!);
      return out;
    }),
    save: jest.fn(async (id: string, c: CanaquizCharacter) => void rows.set(id, c)),
  };
}

function controller(open: (ids: string[]) => string[] = (ids) => ids) {
  const store = fakeStore();
  const users = { profilesOpenTo: jest.fn(async (_r: string, ids: string[]) => open(ids)) };
  const ctl = new CanaquizCharacterController(
    store as unknown as CanaquizCharacterStore,
    users as unknown as UsersService
  );
  return { ctl, store, users };
}

describe('CanaquizCharacterController', () => {
  it('round-trips a character through PUT then GET', async () => {
    const { ctl } = controller();
    expect(await ctl.mine(ME)).toEqual({ character: null });
    const chosen = { ...ZERO, hat: 8, accessory: 2 };
    expect(await ctl.save(ME, chosen)).toEqual({ character: chosen });
    expect(await ctl.mine(ME)).toEqual({ character: chosen });
  });

  it('refuses an out-of-range index with a typed 400 and stores nothing', async () => {
    const { ctl, store } = controller();
    const err = await ctl.save(ME, { ...ZERO, hat: 13 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'CANAQUIZ_CHARACTER_INVALID',
      reason: 'out_of_range',
      field: 'hat',
    });
    expect(store.save).not.toHaveBeenCalled();
  });

  it('keeps only the validated fields, never what rode along', async () => {
    const { ctl, store } = controller();
    await expect(ctl.save(ME, { ...ZERO, admin: true })).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(store.rows.size).toBe(0);
  });

  it('reads other members characters where their profile may be read, and only those', async () => {
    const { ctl, store, users } = controller((ids) => ids.filter((id) => id !== OTHER));
    store.rows.set(ME, ZERO);
    store.rows.set(OTHER, { ...ZERO, skin: 3 });
    const answer = await ctl.many(`${ME},${OTHER},${'c'.repeat(64)}`, ME);
    expect(users.profilesOpenTo).toHaveBeenCalledTimes(1);
    expect(answer).toEqual({ characters: { [ME]: ZERO } });
  });

  it('drops a malformed id before asking the boundary, and refuses a batch past the cap', async () => {
    const { ctl, users } = controller();
    await ctl.many(`${ME}, not an id`, ME);
    expect(users.profilesOpenTo).toHaveBeenCalledWith(ME, [ME]);
    const many = Array.from({ length: 101 }, (_, i) => `u${i}`).join(',');
    await expect(ctl.many(many, ME)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sits behind the nginx guard, which refuses a request without x-user-id', () => {
    const guards: unknown[] = Reflect.getMetadata('__guards__', CanaquizCharacterController);
    expect(guards).toContain(NginxAuthGuard);
    const before = process.env.INTERNAL_SHARED_SECRET;
    process.env.INTERNAL_SHARED_SECRET = 'test-secret';
    try {
      const noHeader = {
        switchToHttp: () => ({ getRequest: () => ({ headers: {} }) }),
      } as unknown as ExecutionContext;
      expect(() => new NginxAuthGuard().canActivate(noHeader)).toThrow(UnauthorizedException);
    } finally {
      if (before === undefined) delete process.env.INTERNAL_SHARED_SECRET;
      else process.env.INTERNAL_SHARED_SECRET = before;
    }
  });

  it('declares no route that takes an id to write', () => {
    const proto = CanaquizCharacterController.prototype as unknown as Record<string, unknown>;
    expect(Object.getOwnPropertyNames(proto).sort()).toEqual([
      'constructor',
      'many',
      'mine',
      'save',
    ]);
  });
});

describe('CanaquizCharacterStore', () => {
  it('reads a stored spec that no longer validates as no character, and says so', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const repo = {
      find: jest.fn(async () => [
        { userId: ME, spec: ZERO },
        { userId: OTHER, spec: { ...ZERO, hat: 99 } },
      ]),
    };
    const store = new CanaquizCharacterStore(repo as unknown as Repository<CanaquizCharacterRow>);
    const read = await store.read([ME, OTHER]);
    expect([...read.keys()]).toEqual([ME]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('out_of_range'));
  });

  it('asks nothing of the database for no ids', async () => {
    const repo = { find: jest.fn() };
    const store = new CanaquizCharacterStore(repo as unknown as Repository<CanaquizCharacterRow>);
    expect((await store.read([])).size).toBe(0);
    expect(repo.find).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  for (const level of ['log', 'debug', 'warn'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => jest.restoreAllMocks());
