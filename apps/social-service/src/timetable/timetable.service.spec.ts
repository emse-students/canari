import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { SECRET_BOX_ENV, openSecret } from '../common/secret-box';
import { TimetableLink } from './entities/timetable-link.entity';
import { IcsFetchError } from './ics-fetch';
import { TIMETABLE_SEAL_PURPOSE, TimetableService, MAX_LINKS_PER_USER } from './timetable.service';
import * as icsFetch from './ics-fetch';

const TOKEN = 'fictional-token-2222';
const URL_OK = `https://portal.example.org/ics/${TOKEN}.ics`;
const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:1',
  'DTSTART:20261109T080000Z',
  'DTEND:20261109T090000Z',
  'SUMMARY:Algebre',
  'LOCATION:F-204',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

jest.mock('../common/ssrf-guard', () => {
  const actual = jest.requireActual('../common/ssrf-guard');
  return {
    ...actual,
    // The DNS answer is a fixture: the real resolver is not asked in a unit test.
    assertHostIsPublic: (host: string) =>
      actual.assertHostIsPublic(host, async () => [{ address: '93.184.216.34' }]),
  };
});

interface Store {
  links: TimetableLink[];
  settings: { userId: string; enabled: boolean }[];
}

function build() {
  const store: Store = { links: [], settings: [] };
  const links = {
    find: jest.fn(async ({ where }: any) => store.links.filter((l) => l.userId === where.userId)),
    findOne: jest.fn(
      async ({ where }: any) =>
        store.links.find(
          (l) => l.userId === where.userId && (where.id === undefined || l.id === where.id)
        ) ?? null
    ),
    count: jest.fn(
      async ({ where }: any) => store.links.filter((l) => l.userId === where.userId).length
    ),
    insert: jest.fn(async (row: any) => {
      store.links.push({ ...row, createdAt: new Date() });
    }),
    update: jest.fn(async ({ id, userId }: any, patch: any) => {
      const row = store.links.find((l) => l.id === id && l.userId === userId);
      if (row) Object.assign(row, patch);
      return { affected: row ? 1 : 0 };
    }),
    delete: jest.fn(async ({ id, userId }: any) => {
      const before = store.links.length;
      store.links = store.links.filter((l) => !(l.id === id && l.userId === userId));
      return { affected: before - store.links.length };
    }),
  };
  const settings = {
    findOne: jest.fn(
      async ({ where }: any) => store.settings.find((s) => s.userId === where.userId) ?? null
    ),
    upsert: jest.fn(async (row: any) => {
      store.settings = store.settings.filter((s) => s.userId !== row.userId).concat(row);
    }),
  };
  const service = new TimetableService(settings as any, links as any);
  return { service, links, settings, store };
}

let logged: string[];
let fetchSpy: jest.SpyInstance;
const previous = process.env[SECRET_BOX_ENV];

beforeEach(() => {
  process.env[SECRET_BOX_ENV] = 'throwaway-test-secret-0123456789abcdef';
  logged = [];
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
      logged.push(String(args[0]));
    });
  }
  fetchSpy = jest.spyOn(icsFetch, 'fetchIcs').mockResolvedValue(ICS);
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  if (previous === undefined) delete process.env[SECRET_BOX_ENV];
  else process.env[SECRET_BOX_ENV] = previous;
});

const add = (s: TimetableService, user = 'u1', url = URL_OK) =>
  s.addLink(user, { name: 'Emploi du temps', url, color: '#1a7f5a' });

describe('activation', () => {
  it('is off until switched on, and the switch follows the account', async () => {
    const { service } = build();
    expect((await service.state('u1')).enabled).toBe(false);
    expect((await service.setEnabled('u1', { enabled: true })).enabled).toBe(true);
    expect((await service.state('u1')).enabled).toBe(true);
    expect((await service.state('u2')).enabled).toBe(false);
    expect((await service.setEnabled('u1', { enabled: false })).enabled).toBe(false);
  });

  it('refuses a body without a boolean', async () => {
    const { service } = build();
    await expect(service.setEnabled('u1', { enabled: 'yes' })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(service.setEnabled('u1', null)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('links at rest', () => {
  it('stores the link ENCRYPTED, bound to its user and row, and never answers it', async () => {
    const { service, store } = build();
    const state = await add(service);
    const row = store.links[0];
    expect(row.sealedUrl.startsWith('v1.')).toBe(true);
    expect(row.sealedUrl).not.toContain('portal.example.org');
    expect(openSecret(TIMETABLE_SEAL_PURPOSE, `timetable:u1:${row.id}`, row.sealedUrl)).toBe(
      URL_OK
    );
    expect(() =>
      openSecret(TIMETABLE_SEAL_PURPOSE, `timetable:u2:${row.id}`, row.sealedUrl)
    ).toThrow('authentication failed');
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(state.links[0]).toEqual({
      id: row.id,
      name: 'Emploi du temps',
      color: '#1a7f5a',
      hidden: false,
      maskedUrl: 'https://portal.example.org/...',
    });
  });

  it('accepts webcal:// and stores the https form', async () => {
    const { service, store } = build();
    await add(service, 'u1', `webcal://portal.example.org/ics/${TOKEN}.ics`);
    expect(
      openSecret(
        TIMETABLE_SEAL_PURPOSE,
        `timetable:u1:${store.links[0].id}`,
        store.links[0].sealedUrl
      )
    ).toBe(URL_OK);
  });

  it('refuses private, loopback, link-local and metadata targets, http, and credentials, storing nothing', async () => {
    const { service, store } = build();
    for (const url of [
      'https://127.0.0.1/a.ics',
      'https://localhost/a.ics',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/a.ics',
      'https://[::1]/a.ics',
      'http://portal.example.org/a.ics',
      'https://user:pw@portal.example.org/a.ics',
      'https://portal.example.org:8080/a.ics',
      'file:///etc/passwd',
    ]) {
      await expect(add(service, 'u1', url)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(store.links).toHaveLength(0);
  });

  it('refuses to store anything when the encryption secret is missing', async () => {
    delete process.env[SECRET_BOX_ENV];
    const { service, store } = build();
    await expect(add(service)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(store.links).toHaveLength(0);
  });

  it('caps the number of links per account and validates name and colour', async () => {
    const { service } = build();
    await expect(
      service.addLink('u1', { name: '', url: URL_OK, color: '#1a7f5a' })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.addLink('u1', { name: 'x', url: URL_OK, color: 'red' })
    ).rejects.toBeInstanceOf(BadRequestException);
    for (let i = 0; i < MAX_LINKS_PER_USER; i += 1) await add(service);
    await expect(add(service)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps one account out of another: update and remove only touch the caller rows', async () => {
    const { service, store } = build();
    await add(service, 'u1');
    const id = store.links[0].id;
    await expect(service.updateLink('u2', id, { hidden: true })).rejects.toMatchObject({
      status: 404,
    });
    await service.removeLink('u2', id);
    expect(store.links).toHaveLength(1);
    await service.removeLink('u1', id);
    expect(store.links).toHaveLength(0);
  });

  it('never logs the link, its path or its token', async () => {
    const { service } = build();
    await add(service);
    await service.test('u1', { url: URL_OK });
    await service.events('u1', '2026-11-09T00:00:00Z', '2026-11-16T00:00:00Z');
    expect(logged.length).toBeGreaterThan(2);
    for (const line of logged) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain('/ics/');
    }
  });
});

describe('"Mes liens" is remembered on the account', () => {
  it('hides and shows a link, and renames and recolours it', async () => {
    const { service } = build();
    const id = (await add(service)).links[0].id;
    expect((await service.updateLink('u1', id, { hidden: true })).links[0].hidden).toBe(true);
    expect((await service.state('u1')).links[0].hidden).toBe(true);
    const after = await service.updateLink('u1', id, {
      hidden: false,
      name: 'Sport',
      color: '#C0392B',
    });
    expect(after.links[0]).toMatchObject({ hidden: false, name: 'Sport', color: '#c0392b' });
    await expect(service.updateLink('u1', id, { hidden: 'no' })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(service.updateLink('u1', id, {})).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('reading (no course is kept)', () => {
  it('answers the parsed events, and READS AGAIN on every call: no server cache', async () => {
    const { service, links, settings, store } = build();
    await add(service);
    const writesBefore =
      links.insert.mock.calls.length +
      links.update.mock.calls.length +
      settings.upsert.mock.calls.length;
    const first = await service.events('u1', '2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z');
    await service.events('u1', '2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z');
    expect(first.links[0]).toMatchObject({ status: 'ok' });
    expect(first.links[0].events[0]).toMatchObject({
      title: 'Algebre',
      room: 'F-204',
      teacher: null,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // Nothing of what was read reached a write: the only rows are the link rows themselves.
    expect(
      links.insert.mock.calls.length +
        links.update.mock.calls.length +
        settings.upsert.mock.calls.length
    ).toBe(writesBefore);
    expect(JSON.stringify(store)).not.toContain('Algebre');
  });

  it('reads the HIDDEN links too: hiding is a display choice, the client filters', async () => {
    const { service } = build();
    const id = (await add(service)).links[0].id;
    await service.updateLink('u1', id, { hidden: true });
    const out = await service.events('u1', '2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z');
    expect(out.links).toHaveLength(1);
  });

  it('isolates a failing link: its status, the others still answer', async () => {
    const { service } = build();
    await add(service, 'u1', 'https://a.example.org/a.ics');
    await add(service, 'u1', 'https://b.example.org/b.ics');
    fetchSpy.mockImplementation(async (url: string) => {
      if (url.includes('a.example.org')) throw new IcsFetchError('refused', 'private address');
      return ICS;
    });
    const out = await service.events('u1', '2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z');
    expect(out.links.map((l) => l.status)).toEqual(['refused', 'ok']);
    expect(out.links[0].events).toEqual([]);
  });

  it('reports a link that does not open (rotated secret) as unavailable and logs it', async () => {
    const { service } = build();
    await add(service);
    process.env[SECRET_BOX_ENV] = 'another-secret-0123456789abcdef012345';
    const out = await service.events('u1', '2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z');
    expect(out.links[0].status).toBe('unavailable');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logged.some((l) => l.includes('does not open'))).toBe(true);
  });

  it('refuses a missing, inverted or over-wide window', async () => {
    const { service } = build();
    for (const [from, to] of [
      [undefined, undefined],
      ['2026-11-10T00:00:00Z', '2026-11-09T00:00:00Z'],
      ['2026-01-01T00:00:00Z', '2027-06-01T00:00:00Z'],
    ]) {
      await expect(service.events('u1', from, to)).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('"Tester" a pasted or a saved link: a status and a count, nothing stored', async () => {
    const { service, links } = build();
    expect(await service.test('u1', { url: URL_OK })).toEqual({ status: 'ok', eventCount: 0 });
    const id = (await add(service)).links[0].id;
    fetchSpy.mockRejectedValueOnce(new IcsFetchError('not_ics', 'content type'));
    expect(await service.test('u1', { id })).toEqual({ status: 'not_ics', eventCount: 0 });
    expect(links.insert).toHaveBeenCalledTimes(1);
  });
});
