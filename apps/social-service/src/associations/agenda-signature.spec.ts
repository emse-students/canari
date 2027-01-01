import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  agendaSubscriptionToken,
  eventIcsSignatureMatches,
  logDigest,
  refuseAnonymousSelection,
  selectionWithinSpaces,
  signEventIcs,
  subscriptionNarrowing,
  verifiedAgendaSubscriptionId,
} from './agenda-signature';
import { AssociationsService } from './associations.service';

const KEY = 'agenda-test-key-0123456789abcdef0123456789';

describe('agenda signature', () => {
  const previous = process.env.AGENDA_SIGNING_KEY;
  beforeAll(() => {
    process.env.AGENDA_SIGNING_KEY = KEY;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previous;
  });

  it('refuses an anonymous selection with the typed 403, whatever it carries (2026-12-29)', () => {
    expect(() => refuseAnonymousSelection()).toThrow(ForbiddenException);
    try {
      refuseAnonymousSelection();
    } catch (error) {
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'AGENDA_SIGNATURE_REQUIRED',
      });
    }
  });

  it('rejects a key shorter than 32 characters instead of signing with it', () => {
    process.env.AGENDA_SIGNING_KEY = 'short';
    try {
      expect(() => agendaSubscriptionToken('00000000-0000-4000-8000-00000000a001')).toThrow(
        'not configured'
      );
    } finally {
      process.env.AGENDA_SIGNING_KEY = KEY;
    }
  });

  describe('selectionWithinSpaces', () => {
    const spaces = [
      { campus: 'gardanne', formation: 'ICM' },
      { campus: 'gardanne', formation: 'ISMIN' },
    ] as const;
    it('allows exactly the reader own pairs, never a campus or a formation alone', () => {
      expect(selectionWithinSpaces({ campus: 'gardanne', formation: 'ICM' }, spaces)).toBe(true);
      expect(selectionWithinSpaces({ campus: 'gardanne', formation: 'ISMIN' }, spaces)).toBe(true);
      expect(selectionWithinSpaces({ campus: 'gardanne', formation: null }, spaces)).toBe(false);
      expect(selectionWithinSpaces({ campus: null, formation: 'ISMIN' }, spaces)).toBe(false);
    });
    it('refuses another campus, another formation, and a pair that is not one of their spaces', () => {
      expect(selectionWithinSpaces({ campus: 'saint-etienne', formation: null }, spaces)).toBe(
        false
      );
      expect(selectionWithinSpaces({ campus: null, formation: 'FISA' }, spaces)).toBe(false);
      expect(selectionWithinSpaces({ campus: 'saint-etienne', formation: 'ICM' }, spaces)).toBe(
        false
      );
    });
    it('lets a reader tied to no formation follow their own campus whole, and nothing else', () => {
      expect(
        selectionWithinSpaces({ campus: 'saint-etienne', formation: null }, [], 'saint-etienne')
      ).toBe(true);
      expect(
        selectionWithinSpaces({ campus: 'gardanne', formation: null }, [], 'saint-etienne')
      ).toBe(false);
      expect(
        selectionWithinSpaces({ campus: 'saint-etienne', formation: 'ICM' }, [], 'saint-etienne')
      ).toBe(false);
      expect(selectionWithinSpaces({ campus: null, formation: 'ICM' }, [], 'saint-etienne')).toBe(
        false
      );
    });
    it('refuses everything to a reader with no space, but not an association-only selection', () => {
      expect(selectionWithinSpaces({ campus: 'gardanne', formation: null }, [])).toBe(false);
      expect(selectionWithinSpaces({ campus: null, formation: null }, [])).toBe(true);
    });
  });
});

describe('the subscription token (2026-11-14)', () => {
  const previous = process.env.AGENDA_SIGNING_KEY;
  beforeAll(() => {
    process.env.AGENDA_SIGNING_KEY = KEY;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previous;
  });

  const ID = '00000000-0000-4000-8000-00000000a001';

  it('is `<id>.<HMAC>`, deterministic, and verifies back to its id', () => {
    const token = agendaSubscriptionToken(ID);
    expect(token.startsWith(`${ID}.`)).toBe(true);
    expect(agendaSubscriptionToken(ID)).toBe(token);
    expect(verifiedAgendaSubscriptionId(token)).toBe(ID);
    expect(verifiedAgendaSubscriptionId(` ${token} `)).toBe(ID);
  });

  it('refuses a tampered signature, a swapped id, a non-uuid and an empty token', () => {
    const token = agendaSubscriptionToken(ID);
    const flipped = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    const other = '00000000-0000-4000-8000-00000000a002';
    expect(verifiedAgendaSubscriptionId(flipped)).toBeNull();
    expect(verifiedAgendaSubscriptionId(`${other}.${token.split('.')[1]}`)).toBeNull();
    expect(verifiedAgendaSubscriptionId(`not-a-uuid.${token.split('.')[1]}`)).toBeNull();
    expect(verifiedAgendaSubscriptionId(ID)).toBeNull();
    expect(verifiedAgendaSubscriptionId('')).toBeNull();
    expect(verifiedAgendaSubscriptionId(undefined)).toBeNull();
  });

  it('is no event signature, and neither is one', () => {
    const token = agendaSubscriptionToken(ID);
    const hmac = token.split('.')[1];
    // An event's signature put after the id is not a token...
    expect(verifiedAgendaSubscriptionId(`${ID}.${signEventIcs(ID)}`)).toBeNull();
    // ...and a token's HMAC is no event's signature.
    expect(eventIcsSignatureMatches(ID, hmac)).toBe(false);
  });

  it('dies with the key: a rotated key ends every token', () => {
    const token = agendaSubscriptionToken(ID);
    process.env.AGENDA_SIGNING_KEY = `${KEY}-rotated`;
    try {
      expect(verifiedAgendaSubscriptionId(token)).toBeNull();
    } finally {
      process.env.AGENDA_SIGNING_KEY = KEY;
    }
  });

  it('names a link by 8 hex of its hash, never by the link itself', () => {
    const sig = agendaSubscriptionToken(ID);
    const name = logDigest(sig);
    expect(name).toMatch(/^[0-9a-f]{8}$/);
    expect(logDigest(` ${sig} `)).toBe(name);
    expect(sig).not.toContain(name);
  });
});

describe('AssociationsService.subscribeAgenda (2026-11-14)', () => {
  const previous = process.env.AGENDA_SIGNING_KEY;
  beforeAll(() => {
    process.env.AGENDA_SIGNING_KEY = KEY;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previous;
  });

  const ID = '00000000-0000-4000-8000-00000000a001';

  function makeService(
    spaces: Array<{ campus: string; formation: string }>,
    profile: { campus: string | null; cursus: unknown; posts?: unknown } | null = null,
    insert: () => Promise<unknown> = () => Promise.resolve([{ id: ID }])
  ) {
    const query = jest.fn((sql: string) => {
      if (sql.includes('INSERT INTO agenda_subscriptions')) return insert();
      if (sql.includes('FROM users WHERE')) return Promise.resolve(profile ? [profile] : []);
      return Promise.resolve(spaces);
    });
    const svc = Object.create(AssociationsService.prototype) as AssociationsService;
    Object.assign(svc, {
      assoRepo: { manager: { query } },
      logger: { warn: jest.fn(), log: jest.fn(), debug: jest.fn(), error: jest.fn() },
      findById: jest.fn(() => Promise.resolve({})),
    });
    return { svc, query };
  }
  const inserts = (query: jest.Mock) =>
    query.mock.calls.map((c) => String(c[0])).filter((sql) => sql.includes('INSERT'));

  it('writes ONE statement, keyed on the selection, and answers the token of the row it returns', async () => {
    const { svc, query } = makeService([{ campus: 'gardanne', formation: 'ICM' }]);
    await expect(
      svc.subscribeAgenda('user-1', { campus: 'gardanne', formation: 'ICM' }, null)
    ).resolves.toEqual({ token: agendaSubscriptionToken(ID) });
    const written = inserts(query);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/ON CONFLICT \("userId", "selectionKey"\) DO UPDATE/);
    expect(written[0]).toMatch(/RETURNING id/);
    expect(query.mock.calls.some((c) => String(c[0]).includes('SELECT id FROM agenda'))).toBe(
      false
    );
    const insertCall = query.mock.calls.find((c) => String(c[0]).includes('INSERT')) as unknown[];
    expect(insertCall[1]).toEqual(['user-1', 'gardanne', 'ICM', null, 'gardanne|ICM|-']);
  });

  it('narrows a subscription to its space or its association, and a campus-alone row (the staff link) to nothing', () => {
    const pair = { campus: 'gardanne', formation: 'ICM', associationId: null };
    expect(subscriptionNarrowing(pair)).toEqual({ campus: 'gardanne', formation: 'ICM' });
    expect(subscriptionNarrowing({ ...pair, associationId: 'a1' })).toEqual({
      campus: 'gardanne',
      formation: 'ICM',
    });
    expect(subscriptionNarrowing({ campus: null, formation: null, associationId: 'a1' })).toEqual({
      campus: null,
      formation: null,
    });
    // The staff link: the holder's whole agenda.
    expect(
      subscriptionNarrowing({ campus: 'gardanne', formation: null, associationId: null })
    ).toEqual({ campus: null, formation: null });
    // A campus beside an association still narrows that association's agenda.
    expect(
      subscriptionNarrowing({ campus: 'gardanne', formation: null, associationId: 'a1' })
    ).toEqual({ campus: 'gardanne', formation: null });
  });

  it('refuses the whole campus to an account with no space and no staff post (owner, 2026-11-24)', async () => {
    for (const posts of [[], ['ALUMNI']]) {
      const { svc } = makeService([], { campus: 'saint-etienne', cursus: [], posts });
      await expect(
        svc.subscribeAgenda('nobody-1', { campus: 'saint-etienne', formation: null }, null)
      ).rejects.toMatchObject({ response: { code: 'AGENDA_SELECTION_FORBIDDEN' } });
    }
  });

  it('lets staff subscribe to their whole campus (the bound the legacy signature had)', async () => {
    const { svc, query } = makeService([], {
      campus: 'saint-etienne',
      cursus: [],
      posts: ['EMSE'],
    });
    await svc.subscribeAgenda('staff-1', { campus: 'saint-etienne', formation: null }, null);
    expect(inserts(query)).toHaveLength(1);
  });

  it('refuses a selection outside the reader spaces and writes nothing', async () => {
    const { svc, query } = makeService([{ campus: 'gardanne', formation: 'ICM' }]);
    await expect(
      svc.subscribeAgenda('user-1', { campus: 'saint-etienne', formation: 'ICM' }, null)
    ).rejects.toMatchObject({ response: { code: 'AGENDA_SELECTION_FORBIDDEN' } });
    expect(inserts(query)).toHaveLength(0);
  });

  it('checks the signing key BEFORE writing: an unset key is a 503 and no row', async () => {
    const { svc, query } = makeService([{ campus: 'gardanne', formation: 'ICM' }]);
    delete process.env.AGENDA_SIGNING_KEY;
    try {
      await expect(
        svc.subscribeAgenda('user-1', { campus: 'gardanne', formation: 'ICM' }, null)
      ).rejects.toMatchObject({ status: 503 });
    } finally {
      process.env.AGENDA_SIGNING_KEY = KEY;
    }
    expect(inserts(query)).toHaveLength(0);
  });

  it('maps a foreign-key violation (the association deleted meanwhile) to the 404 findById gives, by SQLSTATE', async () => {
    const fk = Object.assign(new Error('any wording at all'), { code: '23503' });
    const { svc } = makeService([], null, () => Promise.reject(fk));
    await expect(
      svc.subscribeAgenda('user-1', { campus: null, formation: null }, ID)
    ).rejects.toBeInstanceOf(NotFoundException);
    // Any other failure is not dressed up as a 404.
    const other = Object.assign(new Error('violates foreign key constraint'), { code: '57014' });
    const { svc: svc2 } = makeService([], null, () => Promise.reject(other));
    await expect(
      svc2.subscribeAgenda('user-1', { campus: null, formation: null }, ID)
    ).rejects.toBe(other);
  });
});
