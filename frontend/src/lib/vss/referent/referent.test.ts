/**
 * The referents' space without a phone: the native side and the routes are stood in for, so what is
 * checked is the decision - what is written, when it is written again, and when it stops.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import type { DossierView, TeamView } from './native';

const native = vi.hoisted(() => ({
  syncDossier: vi.fn(),
  writeDossierAct: vi.fn(),
  syncTeam: vi.fn(),
  writeTeamAct: vi.fn(),
  cardOf: vi.fn(),
  forget: vi.fn(),
  lock: vi.fn(),
  unlock: vi.fn(),
}));
const api = vi.hoisted(() => ({
  readDossier: vi.fn(),
  appendDossierEntry: vi.fn(),
  appendTeamEntry: vi.fn(),
  listDossiers: vi.fn(),
}));
const anonymous = vi.hoisted(() => ({ readScheme: vi.fn() }));

vi.mock('./native', () => native);
vi.mock('./api', () => api);
vi.mock('../anonymousApi', () => anonymous);

const { InDoubt, OpenDossier, Team } = await import('./space.svelte');
const { cardText, invitationText, readCardText, readInvitation } = await import('./qr');
const { dispositifHex, dispositifUuid } = await import('../engine');

const SCHEME = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';

function team(length = 3): TeamView {
  return {
    dispositif: dispositifHex(SCHEME),
    name: 'Test',
    demonstration: true,
    creator: 'admin',
    length,
    head: 'ab'.repeat(32),
    form: null,
    root: 'root',
    me: { device: 'cd'.repeat(32), account: 'root' },
    referents: [],
    proposals: [],
    journal: [],
  };
}

function dossier(over: Partial<DossierView> = {}): DossierView {
  return {
    id: 'ef'.repeat(32),
    length: 1,
    form: '00'.repeat(32),
    excluded: [],
    readers: [],
    owed: [],
    admissions: [],
    needsRekey: false,
    holdsKey: true,
    untoldFaults: [],
    arrivals: [],
    forked: false,
    texts: [{ seq: 0, account: null, text: JSON.stringify({ v: 1, answers: {} }) }],
    ...over,
  };
}

/** The native side answers these views in turn, one per read of the log. */
function servesDossier(...views: DossierView[]): void {
  for (const view of views) native.syncDossier.mockResolvedValueOnce({ view, giveBack: [] });
}

beforeEach(() => {
  vi.resetAllMocks();
  anonymous.readScheme.mockResolvedValue({ id: SCHEME, chain: [], document: null });
  native.syncTeam.mockResolvedValue({ view: team(), giveBack: [] });
  api.readDossier.mockResolvedValue({ dispositif: SCHEME, entries: [] });
  api.appendDossierEntry.mockResolvedValue({ length: 2 });
});

describe('the codes two screens show each other', () => {
  it('reads back what it wrote, and nothing else', () => {
    const invitation = { dispositif: 'a'.repeat(32), length: 4, head: 'b'.repeat(64) };
    expect(readInvitation(invitationText(invitation))).toEqual(invitation);
    const card = { dispositif: 'a'.repeat(32), card: 'AAAA+/==' };
    expect(readCardText(cardText(card))).toEqual(card);
    expect(readInvitation(cardText(card))).toBeNull();
    expect(readCardText(invitationText(invitation))).toBeNull();
    expect(readInvitation(`${invitationText(invitation)}:more`)).toBeNull();
    expect(readInvitation('canari-vss-invite:x:1:y')).toBeNull();
  });

  it('gives back the UUID of a scheme whose bytes a code carried', () => {
    expect(dispositifUuid(dispositifHex(SCHEME))).toBe(SCHEME);
  });
});

describe('the upkeep a log owes from this phone', () => {
  it('changes the key first, then hands each newcomer the past, then stops', async () => {
    const open = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    servesDossier(dossier({ needsRekey: true, admissions: [{ device: 'd1', account: 'new' }] }));
    await open.sync();
    native.writeDossierAct.mockResolvedValueOnce('rekey').mockResolvedValueOnce('admit');
    servesDossier(
      dossier({ length: 2, admissions: [{ device: 'd1', account: 'new' }] }),
      dossier({ length: 3 })
    );

    expect(await open.upkeep()).toBe(2);
    expect(native.writeDossierAct.mock.calls.map((c) => c[2])).toEqual([
      { kind: 'rekey' },
      { kind: 'admit', device: 'd1' },
    ]);
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['rekey', 'admit']);
  });

  it('stops, never loops, when an act it sent changed nothing in the log', async () => {
    const open = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    servesDossier(dossier({ needsRekey: true }));
    await open.sync();
    native.writeDossierAct.mockResolvedValue('rekey');
    servesDossier(dossier({ needsRekey: true }));

    expect(await open.upkeep()).toBe(0);
    expect(api.appendDossierEntry).toHaveBeenCalledTimes(1);
  });
});

describe('writing against somebody else', () => {
  it('decides again when somebody wrote first, and gives up when nobody did', async () => {
    const open = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    servesDossier(dossier());
    await open.sync();
    const refused = new ApiRefusalError(400, 'broken-chain', 'refused');
    api.appendDossierEntry.mockRejectedValueOnce(refused).mockResolvedValueOnce({ length: 3 });
    native.writeDossierAct.mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    servesDossier(dossier({ length: 2 }), dossier({ length: 3 }));

    await open.send('bonjour');
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['first', 'second']);

    api.appendDossierEntry.mockRejectedValueOnce(refused);
    native.writeDossierAct.mockResolvedValueOnce('third');
    servesDossier(dossier({ length: 3 }));
    await expect(open.send('encore')).rejects.toBe(refused);
  });

  it('keeps the bytes of a lost answer and sends those again, never new ones', async () => {
    const open = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    servesDossier(dossier());
    await open.sync();
    api.appendDossierEntry.mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'));
    native.writeDossierAct.mockResolvedValueOnce('once');

    await expect(open.send('bonjour')).rejects.toBeInstanceOf(InDoubt);
    expect(open.pending).toBe('once');

    servesDossier(dossier({ length: 2 }));
    await open.retry();
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['once', 'once']);
    expect(native.writeDossierAct).toHaveBeenCalledTimes(1);
    expect(open.pending).toBeNull();
  });
});

describe('the team', () => {
  it('sends the published text with the act that signs its hash, and again on a retry', async () => {
    const t = new Team(SCHEME);
    native.writeTeamAct.mockResolvedValueOnce('publish');
    api.appendTeamEntry
      .mockRejectedValueOnce(new ApiRefusalError(503, null, 'down'))
      .mockResolvedValueOnce({ length: 4 });

    await expect(
      t.act({ kind: 'publish-form', hash: '11'.repeat(32) }, '{"v":1}')
    ).rejects.toBeInstanceOf(InDoubt);
    await t.retry();
    expect(api.appendTeamEntry.mock.calls).toEqual([
      [SCHEME, 'publish', '{"v":1}'],
      [SCHEME, 'publish', '{"v":1}'],
    ]);
  });

  it('says that the server lost entries this phone holds', async () => {
    native.syncTeam.mockResolvedValueOnce({ view: team(), giveBack: ['x'] });
    const t = new Team(SCHEME);
    await t.sync();
    expect(t.lost).toBe(true);
    expect(t.inPost).toBe(true);
  });
});
