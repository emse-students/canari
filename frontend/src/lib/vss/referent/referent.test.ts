/**
 * The referents' space without a phone: the native side and the routes are stood in for, so what is
 * checked is the decision - what is written, when it is written again, and when it stops.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import type { DossierView, NotesView, TeamView } from './native';

const native = vi.hoisted(() => ({
  identityKey: vi.fn(),
  syncDossier: vi.fn(),
  writeDossierAct: vi.fn(),
  syncNotes: vi.fn(),
  writeNotesAct: vi.fn(),
  syncTeam: vi.fn(),
  writeTeamAct: vi.fn(),
  cardOf: vi.fn(),
  forget: vi.fn(),
  dropDossiers: vi.fn(),
  forgetLedger: vi.fn(),
  forgetScheme: vi.fn(),
  heldSchemes: vi.fn(),
  lock: vi.fn(),
  unlock: vi.fn(),
}));
const api = vi.hoisted(() => ({
  readDossier: vi.fn(),
  probeReader: vi.fn(),
  appendDossierEntry: vi.fn(),
  appendTeamEntry: vi.fn(),
  listDossiers: vi.fn(),
  listDestroyed: vi.fn(),
  ackDestroyed: vi.fn(),
  DESTROYED_PAGE: 256,
  restoreTeamEntries: vi.fn(),
  restoreDossierEntries: vi.fn(),
  readNotes: vi.fn(),
  appendNoteEntry: vi.fn(),
  restoreNoteEntries: vi.fn(),
  readSignerName: vi.fn(),
}));
const anonymous = vi.hoisted(() => ({ readScheme: vi.fn() }));

vi.mock('./native', () => native);
vi.mock('./api', () => api);
vi.mock('../anonymousApi', () => anonymous);
const mls = vi.hoisted(() => ({ fetchDeviceSignatureKeys: vi.fn(), getDeviceId: vi.fn() }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: { ensureMls: () => mls },
}));
// The signed-in account: the decoy lookups ask about it.
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'root' }));

const {
  Desk,
  DossierNotes,
  forgetRetiredSchemes,
  handBackPages,
  InDoubt,
  OpenDossier,
  referentSession,
  Team,
} = await import('./space.svelte');
const { judgeIdentity, recordFirstSight, signerNameOf } = await import('./identity');
const { cardText, invitationText, readCardText, readInvitation } = await import('./qr');
const { dispositifHex, dispositifUuid, VssError } = await import('../engine');

const SCHEME = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
/** What a referent's "bonjour" is sealed as: the versioned text both sides read. */
const SAID = JSON.stringify({ v: 1, text: 'bonjour' });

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
    texts: [{ seq: 0, account: null, text: JSON.stringify({ v: 1, answers: {} }), kind: 'report' }],
    case: {
      state: 'received',
      by: null,
      years: null,
      erasePending: false,
      consentOpen: false,
      life: [],
    },
    ...over,
  };
}

/**
 * One read of a dossier: the entries the server serves (what proves an entry was kept) and the view the
 * native side judges from them.
 */
function servesDossier(entries: string[], view: DossierView): void {
  api.readDossier.mockResolvedValueOnce({ dispositif: SCHEME, entries });
  native.syncDossier.mockResolvedValueOnce({ view, giveBack: [] });
}

/** One read of the chain: its entries, and the view judged from them. */
function servesTeam(chain: string[], length = chain.length): void {
  anonymous.readScheme.mockResolvedValueOnce({ id: SCHEME, chain, document: null });
  native.syncTeam.mockResolvedValueOnce({ view: team(length), giveBack: [] });
}

/** A dossier no earlier test touched: what is in doubt outlives a page, and so a test. */
async function opened(entries: string[] = ['report'], view = dossier()) {
  const open = new OpenDossier(new Team(SCHEME), crypto.randomUUID().replaceAll('-', ''));
  servesDossier(entries, view);
  await open.sync();
  return open;
}

function notesView(over: Partial<NotesView> = {}): NotesView {
  return {
    length: 0,
    open: false,
    holdsKey: false,
    needsRekey: false,
    admissions: [],
    untoldFaults: [],
    forked: false,
    texts: [],
    ...over,
  };
}

/** One read of the notes: the entries served, and the view judged from them. */
function servesNotes(entries: string[], view: NotesView, giveBack: string[] = []): void {
  api.readNotes.mockResolvedValueOnce({ entries });
  native.syncNotes.mockResolvedValueOnce({ view, giveBack });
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
    const owed = [{ device: 'd1', account: 'new' }];
    const open = await opened(['report'], dossier({ needsRekey: true, admissions: owed }));
    native.writeDossierAct.mockResolvedValueOnce('rekey').mockResolvedValueOnce('admit');
    servesDossier(['report', 'rekey'], dossier({ length: 2, admissions: owed }));
    servesDossier(['report', 'rekey', 'admit'], dossier({ length: 3 }));

    expect(await open.upkeep()).toBe(2);
    expect(native.writeDossierAct.mock.calls.map((c) => c[2])).toEqual([
      { kind: 'rekey' },
      { kind: 'admit', device: 'd1' },
    ]);
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['rekey', 'admit']);
  });

  it('stops, never loops, when the log still owes the very act it holds', async () => {
    const open = await opened(['report'], dossier({ needsRekey: true }));
    native.writeDossierAct.mockResolvedValue('rekey');
    // The server keeps the entry and pads the log: it grows, and still owes a new key.
    servesDossier(['report', 'void', 'rekey'], dossier({ length: 3, needsRekey: true }));

    await expect(open.upkeep()).rejects.toEqual(new VssError('stuck'));
    expect(api.appendDossierEntry).toHaveBeenCalledTimes(1);
  });
});

describe('the life of a dossier', () => {
  it('hands a take-charge to the native side, and sends what it signed', async () => {
    const open = await opened();
    native.writeDossierAct.mockResolvedValueOnce('signed');
    servesDossier(['report', 'signed'], dossier({ length: 2 }));
    await open.lifeAct({ kind: 'take-charge' });
    expect(native.writeDossierAct.mock.calls.at(-1)?.[2]).toEqual({ kind: 'take-charge' });
    expect(api.appendDossierEntry.mock.calls.at(-1)?.[1]).toBe('signed');
  });

  it('closes with the years the form states', async () => {
    const open = await opened();
    native.writeDossierAct.mockResolvedValueOnce('closed');
    servesDossier(['report', 'closed'], dossier({ length: 2 }));
    await open.lifeAct({ kind: 'close', years: 7 });
    expect(native.writeDossierAct.mock.calls[0][2]).toEqual({ kind: 'close', years: 7 });
  });

  it('draws the state, the weeks and the life lines, and keeps consents out of the talk', async () => {
    const open = new OpenDossier(new Team(SCHEME), crypto.randomUUID().replaceAll('-', ''));
    const weeks = { closedWeek: '2026-12-14', destroyWeek: '2031-12-22', eraseDueWeek: null };
    api.readDossier.mockResolvedValueOnce({ dispositif: SCHEME, entries: ['report'], life: weeks });
    native.syncDossier.mockResolvedValueOnce({
      view: dossier({
        texts: [
          { seq: 0, account: null, text: JSON.stringify({ v: 1, answers: {} }), kind: 'report' },
          { seq: 2, account: null, text: 'sealed-consent', kind: 'consent' },
        ],
        case: {
          state: 'closed',
          by: 'root',
          years: 5,
          erasePending: false,
          consentOpen: true,
          life: [{ seq: 2, account: null, kind: 'consent', years: null }],
        },
      }),
      giveBack: [],
    });
    await open.sync();
    expect(open.weeks).toEqual(weeks);
    expect(open.view?.case.state).toBe('closed');
    expect(open.talk.filter((line) => line.kind === 'message')).toEqual([]);
    expect(open.talk.filter((line) => line.kind === 'life').map((line) => line.event)).toEqual([
      'consent',
    ]);
  });

  it('writes nothing while an earlier entry is in doubt', async () => {
    const open = await opened();
    api.appendDossierEntry.mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'));
    native.writeDossierAct.mockResolvedValueOnce('lost');
    await expect(open.lifeAct({ kind: 'reopen' })).rejects.toBeInstanceOf(InDoubt);
    const before = native.writeDossierAct.mock.calls.length;
    await expect(open.lifeAct({ kind: 'take-charge' })).rejects.toBeInstanceOf(InDoubt);
    expect(native.writeDossierAct.mock.calls.length).toBe(before);
  });
});

describe('exporting a dossier: the record first, the file after', () => {
  const standing = (length: number, life: { seq: number; kind: 'export' }[] = []) =>
    dossier({
      length,
      case: {
        state: 'taken',
        by: 'root',
        years: null,
        erasePending: false,
        consentOpen: life.length === 0,
        life: life.map((entry) => ({ ...entry, account: 'root', years: null })),
      },
    });
  const draw = vi.fn(async () => {});

  beforeEach(() => {
    referentSession.account = 'root';
    draw.mockClear();
  });

  it('draws only once the server accepted the record, and the record is sealed', async () => {
    const open = await opened(['report'], standing(1));
    servesDossier(['report'], standing(1));
    native.writeDossierAct.mockResolvedValueOnce('record');
    // The send proves the record is kept by reading the log again, and the export reads it once more.
    servesDossier(['report', 'record'], standing(2, [{ seq: 1, kind: 'export' }]));
    servesDossier(['report', 'record'], standing(2, [{ seq: 1, kind: 'export' }]));
    await open.exportAfterRecord('le PDF', draw);
    expect(draw).toHaveBeenCalledTimes(1);
    const act = native.writeDossierAct.mock.calls[0][2] as { kind: string; text: string };
    expect(act.kind).toBe('export-record');
    expect(act.text).not.toBe('le PDF');
    // The file is made after the append, never before.
    expect(api.appendDossierEntry.mock.invocationCallOrder[0]).toBeLessThan(
      draw.mock.invocationCallOrder[0]
    );
  });

  it('makes no file, and writes nothing, when the consent was withdrawn', async () => {
    const open = await opened(['report'], standing(1));
    servesDossier(
      ['report'],
      dossier({
        case: {
          state: 'taken',
          by: 'root',
          years: null,
          erasePending: false,
          consentOpen: false,
          life: [],
        },
      })
    );
    await expect(open.exportAfterRecord('le PDF', draw)).rejects.toEqual(
      new VssError('would-be-void')
    );
    expect(draw).not.toHaveBeenCalled();
    expect(native.writeDossierAct).not.toHaveBeenCalled();
  });

  it('makes no file for the second of two referents racing for one consent', async () => {
    const open = await opened(['report'], standing(1));
    servesDossier(['report'], standing(1));
    // The colleague's record landed first: ours quotes a head that moved and is refused ...
    native.writeDossierAct.mockResolvedValueOnce('mine');
    api.appendDossierEntry.mockRejectedValueOnce(
      new ApiRefusalError(400, 'broken-chain', 'refused')
    );
    servesTeam(['g'], 1);
    servesDossier(
      ['report', 'theirs'],
      dossier({
        length: 2,
        case: {
          state: 'taken',
          by: 'root',
          years: null,
          erasePending: false,
          consentOpen: false,
          life: [],
        },
      })
    );
    // ... and decided again against the log as it now stands, the core refuses: the consent is used up.
    native.writeDossierAct.mockRejectedValueOnce(new VssError('would-be-void'));
    await expect(open.exportAfterRecord('le PDF', draw)).rejects.toEqual(
      new VssError('would-be-void')
    );
    expect(draw).not.toHaveBeenCalled();
  });

  it('makes no file when the record is lost: the answer is in doubt', async () => {
    const open = await opened(['report'], standing(1));
    servesDossier(['report'], standing(1));
    native.writeDossierAct.mockResolvedValueOnce('record');
    api.appendDossierEntry.mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'));
    await expect(open.exportAfterRecord('le PDF', draw)).rejects.toBeInstanceOf(InDoubt);
    expect(draw).not.toHaveBeenCalled();
  });

  it('never sends an in-doubt export record again: it is dropped and the log read again', async () => {
    const open = await opened(['report'], standing(1));
    servesDossier(['report'], standing(1));
    native.writeDossierAct.mockResolvedValueOnce('record');
    api.appendDossierEntry.mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'));
    await expect(open.exportAfterRecord('le PDF', draw)).rejects.toBeInstanceOf(InDoubt);
    expect(open.pending?.act.kind).toBe('export-record');
    const sent = api.appendDossierEntry.mock.calls.length;
    // The first send did land: the log shows the export, and the consent is used up.
    servesDossier(['report', 'record'], standing(2, [{ seq: 1, kind: 'export' }]));
    await open.retry();
    expect(api.appendDossierEntry.mock.calls.length).toBe(sent);
    expect(open.pending).toBeNull();
    expect(open.view?.case.consentOpen).toBe(false);
    expect(draw).not.toHaveBeenCalled();
  });

  it('makes no file when the record did not stand in the log it was kept in', async () => {
    const open = await opened(['report'], standing(1));
    servesDossier(['report'], standing(1));
    native.writeDossierAct.mockResolvedValueOnce('record');
    // Kept, but judged void: no export line in the life of the dossier.
    servesDossier(['report', 'record'], standing(2));
    servesDossier(['report', 'record'], standing(2));
    await expect(open.exportAfterRecord('le PDF', draw)).rejects.toEqual(
      new VssError('would-be-void')
    );
    expect(draw).not.toHaveBeenCalled();
  });
});

describe('writing against somebody else', () => {
  it('decides again when somebody wrote first, and gives up when nobody did', async () => {
    const open = await opened();
    const refused = new ApiRefusalError(400, 'broken-chain', 'refused');
    api.appendDossierEntry.mockRejectedValueOnce(refused).mockResolvedValueOnce({ length: 3 });
    native.writeDossierAct.mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    servesDossier(['report', 'theirs'], dossier({ length: 2 }));
    servesDossier(['report', 'theirs', 'second'], dossier({ length: 3 }));

    await open.send('bonjour');
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['first', 'second']);

    api.appendDossierEntry.mockRejectedValueOnce(refused);
    native.writeDossierAct.mockResolvedValueOnce('third');
    servesDossier(['report', 'theirs', 'second'], dossier({ length: 3 }));
    await expect(open.send('encore')).rejects.toBe(refused);
  });

  it('decides again when only the chain moved: the server judges a dossier against it', async () => {
    const open = await opened();
    api.appendDossierEntry
      .mockRejectedValueOnce(new ApiRefusalError(400, 'broken-chain', 'refused'))
      .mockResolvedValueOnce({ length: 2 });
    native.writeDossierAct.mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    servesTeam(['g', 'a', 'b', 'c'], 4);
    servesDossier(['report'], dossier());
    servesDossier(['report', 'second'], dossier({ length: 2 }));

    await open.send('bonjour');
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['first', 'second']);
  });

  it('says a yes is a loss when the log served back lacks the entry', async () => {
    const open = await opened();
    native.writeDossierAct.mockResolvedValueOnce('mine');
    servesDossier(['report', 'theirs'], dossier({ length: 2 }));

    await expect(open.send('bonjour')).rejects.toEqual(new VssError('dropped'));
  });

  it('keeps the bytes of a lost answer and sends those again, never new ones', async () => {
    const open = await opened();
    api.appendDossierEntry.mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'));
    native.writeDossierAct.mockResolvedValueOnce('once');

    await expect(open.send('bonjour')).rejects.toBeInstanceOf(InDoubt);
    expect(open.pending?.entry).toBe('once');
    // Nothing new is written while it is in doubt.
    await expect(open.send('autre chose')).rejects.toBeInstanceOf(InDoubt);
    expect(native.writeDossierAct).toHaveBeenCalledTimes(1);

    servesDossier(['report', 'once'], dossier({ length: 2 }));
    await open.retry();
    expect(api.appendDossierEntry.mock.calls.map((c) => c[1])).toEqual(['once', 'once']);
    expect(open.pending).toBeNull();
  });

  it('writes the act again when its place was taken while its answer was lost', async () => {
    const open = await opened();
    api.appendDossierEntry
      .mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'))
      .mockRejectedValueOnce(new ApiRefusalError(400, 'broken-chain', 'refused'))
      .mockResolvedValueOnce({ length: 3 });
    native.writeDossierAct.mockResolvedValueOnce('once').mockResolvedValueOnce('again');
    await expect(open.send('bonjour')).rejects.toBeInstanceOf(InDoubt);

    servesDossier(['report', 'theirs'], dossier({ length: 2 }));
    servesDossier(['report', 'theirs', 'again'], dossier({ length: 3 }));
    await open.retry();
    expect(native.writeDossierAct.mock.calls.map((c) => c[2])).toEqual([
      { kind: 'message', text: SAID },
      { kind: 'message', text: SAID },
    ]);
    expect(open.pending).toBeNull();
  });

  it('ends a retry on the entry having landed, even when the copy is refused', async () => {
    const open = await opened();
    api.appendDossierEntry
      .mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'))
      .mockRejectedValueOnce(new ApiRefusalError(400, 'broken-chain', 'refused'));
    native.writeDossierAct.mockResolvedValueOnce('once');
    await expect(open.send('bonjour')).rejects.toBeInstanceOf(InDoubt);

    servesDossier(['report', 'once', 'theirs'], dossier({ length: 3 }));
    await open.retry();
    expect(native.writeDossierAct).toHaveBeenCalledTimes(1);
    expect(open.pending).toBeNull();
  });
});

describe('an entry this phone cannot settle', () => {
  it('keeps it, and says the refusal as it is, when the log read back is refused here', async () => {
    const open = await opened();
    native.writeDossierAct.mockResolvedValueOnce('mine');
    api.readDossier.mockResolvedValueOnce({ dispositif: SCHEME, entries: ['report', 'mine'] });
    native.syncDossier.mockRejectedValueOnce(new VssError('diverged'));

    const failure = await open.send('bonjour').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(InDoubt);
    expect((failure as InstanceType<typeof InDoubt>).cause).toEqual(new VssError('diverged'));
    expect(open.pending?.entry).toBe('mine');
  });

  it('keeps the act when deciding it again fails for a reason that settles nothing', async () => {
    const open = await opened();
    api.appendDossierEntry
      .mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'))
      .mockRejectedValueOnce(new ApiRefusalError(400, 'broken-chain', 'refused'));
    native.writeDossierAct
      .mockResolvedValueOnce('once')
      .mockRejectedValueOnce(new VssError('locked'));
    await expect(open.send('bonjour')).rejects.toBeInstanceOf(InDoubt);

    servesDossier(['report', 'theirs'], dossier({ length: 2 }));
    await expect(open.retry()).rejects.toEqual(new VssError('locked'));
    expect(open.pending?.act).toEqual({ kind: 'message', text: SAID });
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
    // A second publication waits: sending it would put the first's bytes under its text.
    await expect(
      t.act({ kind: 'publish-form', hash: '22'.repeat(32) }, '{"v":2}')
    ).rejects.toBeInstanceOf(InDoubt);
    servesTeam(['g', 'publish']);
    await t.retry();
    expect(api.appendTeamEntry.mock.calls).toEqual([
      [SCHEME, 'publish', '{"v":1}'],
      [SCHEME, 'publish', '{"v":1}'],
    ]);
    expect(native.writeTeamAct).toHaveBeenCalledTimes(1);
    expect(t.pending).toBeNull();
  });

  it('hands back what a restored server lost, then reads it whole', async () => {
    native.syncTeam
      .mockResolvedValueOnce({ view: team(), giveBack: ['x'] })
      .mockResolvedValueOnce({ view: team(), giveBack: [] });
    api.restoreTeamEntries.mockResolvedValueOnce({ length: 3 });
    const t = new Team(SCHEME);
    await t.sync();
    expect(api.restoreTeamEntries).toHaveBeenCalledWith(SCHEME, ['x']);
    expect(t.lost).toBe(false);
  });

  it('hands back in order, in pages the server takes', () => {
    const small = Array.from({ length: 600 }, (_, i) => `e${i}`);
    const pages = handBackPages(small);
    expect(pages.map((p) => p.length)).toEqual([256, 256, 88]);
    expect(pages.flat()).toEqual(small);
    const large = Array.from({ length: 10 }, () => 'x'.repeat(1024 * 1024));
    expect(handBackPages(large).map((p) => p.length)).toEqual([4, 4, 2]);
  });

  it('says the loss once the hand-back is refused, or once a server keeps losing', async () => {
    native.syncTeam.mockResolvedValue({ view: team(), giveBack: ['x'] });
    api.restoreTeamEntries.mockRejectedValueOnce(new ApiRefusalError(404, null, 'gone'));
    const refused = new Team(SCHEME);
    await refused.sync();
    expect(refused.lost).toBe(true);
    expect(refused.inPost).toBe(true);

    api.restoreTeamEntries.mockResolvedValueOnce({ length: 3 });
    const forgetful = new Team(SCHEME);
    await forgetful.sync();
    expect(forgetful.lost).toBe(true);
    expect(api.restoreTeamEntries).toHaveBeenCalledTimes(2);
  });
});

describe("the report's identity", () => {
  const claim = { account: 'ana', device: 'phone', signature: 'c2ln' };
  const identified = JSON.stringify({ v: 1, answers: {}, identity: claim });
  const nameless = JSON.stringify({ v: 1, answers: {} });
  const check = (key: string | null) =>
    JSON.stringify({ v: 1, check: { account: 'ana', device: 'phone', key } });
  const sighted = JSON.stringify({ v: 1, check: { anonymous: true } });
  const text = (seq: number, account: string | null, sealed: string | null) => ({
    seq,
    account,
    text: sealed,
    kind: seq === 0 ? ('report' as const) : ('message' as const),
  });
  const listed = (...keys: number[]) =>
    mls.fetchDeviceSignatureKeys.mockResolvedValueOnce({
      kind: 'keys',
      keys: keys.map((k) => new Uint8Array([k])),
    });

  /** A dossier holding `report`, and its notes holding `notes` (written by whom each says). */
  async function read(report: string | null, notes: { account: string; text: string }[] = []) {
    const view = dossier({ texts: [text(0, null, report)] });
    native.syncDossier.mockResolvedValue({ view, giveBack: [] });
    api.readDossier.mockResolvedValue({ dispositif: SCHEME, entries: ['e0'] });
    const t = new Team(SCHEME);
    await t.sync();
    const open = new OpenDossier(t, crypto.randomUUID().replaceAll('-', ''));
    await open.sync();
    const kept = new DossierNotes(open);
    servesNotes(
      notes.map((_, i) => `n${i}`),
      notesView({
        length: notes.length,
        open: notes.length > 0,
        holdsKey: true,
        texts: notes.map((n, i) => text(i, n.account, n.text)),
      })
    );
    await kept.sync();
    return { open, notes: kept };
  }

  /** The next note written is kept and read back as `sealed`, by root. */
  function keepsNote(sealed: string): void {
    native.writeNotesAct.mockResolvedValueOnce('n0');
    api.appendNoteEntry.mockResolvedValueOnce({ length: 1 });
    servesNotes(
      ['n0'],
      notesView({ length: 1, open: true, holdsKey: true, texts: [text(0, 'root', sealed)] })
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    anonymous.readScheme.mockResolvedValue({ id: SCHEME, chain: [], document: null });
    native.syncTeam.mockResolvedValue({ view: team(), giveBack: [] });
  });

  it('is checked on this phone, and the first verdict written in the notes, never the dossier', async () => {
    const { open, notes } = await read(identified);
    listed(1);
    native.identityKey.mockResolvedValueOnce('AQ==');
    keepsNote(check('AQ=='));

    expect(await judgeIdentity(open, notes)).toEqual({
      kind: 'verified',
      holds: true,
      disputedBy: null,
    });
    expect(native.writeNotesAct.mock.calls[0][2]).toEqual({
      kind: 'message',
      text: check('AQ=='),
    });
    expect(api.appendDossierEntry).not.toHaveBeenCalled();
    // A verdict is no line of the notes, nor of the talk.
    expect(notes.notes).toEqual([]);
    expect(open.talk).toEqual([]);
  });

  it('believes no record over its own check, and names whoever recorded otherwise', async () => {
    const said = await read(identified, [{ account: 'bob', text: check(null) }]);
    listed(1);
    native.identityKey.mockResolvedValueOnce('AQ==');
    expect(await judgeIdentity(said.open, said.notes)).toEqual({
      kind: 'verified',
      holds: true,
      disputedBy: 'bob',
    });

    const vouched = await read(identified, [{ account: 'bob', text: check('Ag==') }]);
    listed(1);
    native.identityKey.mockResolvedValueOnce(null);
    expect(await judgeIdentity(vouched.open, vouched.notes)).toEqual({
      kind: 'verified',
      holds: false,
      disputedBy: 'bob',
    });
    // The first verdict stays the only one: nothing is written over it.
    expect(native.writeNotesAct).not.toHaveBeenCalled();
  });

  it('falls back on the first record, named, once the device is listed no more', async () => {
    const vouched = await read(identified, [{ account: 'bob', text: check('AQ==') }]);
    mls.fetchDeviceSignatureKeys.mockResolvedValue({ kind: 'keys', keys: [] });
    native.identityKey.mockResolvedValueOnce('AQ==').mockResolvedValueOnce(null);
    expect(await judgeIdentity(vouched.open, vouched.notes)).toEqual({
      kind: 'recorded',
      by: 'bob',
      holds: true,
    });
    // The key it recorded does not verify the signature: the record is broken, and said so.
    expect(await judgeIdentity(vouched.open, vouched.notes)).toEqual({
      kind: 'recorded',
      by: 'bob',
      holds: false,
    });

    const refused = await read(identified, [{ account: 'bob', text: check(null) }]);
    expect(await judgeIdentity(refused.open, refused.notes)).toEqual({
      kind: 'recorded',
      by: 'bob',
      holds: null,
    });
    expect(native.writeNotesAct).not.toHaveBeenCalled();
  });

  it('writes its one note even when the device lists no key, and nothing when nobody answered', async () => {
    const unlisted = JSON.stringify({
      v: 1,
      check: { account: 'ana', device: 'phone', unlisted: true },
    });
    const silent = await read(identified);
    mls.fetchDeviceSignatureKeys.mockResolvedValueOnce({ kind: 'unanswered', detail: 'offline' });
    expect(await judgeIdentity(silent.open, silent.notes)).toEqual({ kind: 'unchecked' });
    expect(native.writeNotesAct).not.toHaveBeenCalled();

    // No key listed: a note all the same, or the dossiers without one would mark the signed reports.
    const { open, notes } = await read(identified);
    mls.fetchDeviceSignatureKeys.mockResolvedValueOnce({ kind: 'keys', keys: [] });
    keepsNote(unlisted);
    await recordFirstSight(open, notes);
    expect(native.writeNotesAct.mock.calls[0][2]).toEqual({ kind: 'message', text: unlisted });
    // It concludes nothing: a later phone with nothing listed still says unchecked.
    mls.fetchDeviceSignatureKeys.mockResolvedValueOnce({ kind: 'keys', keys: [] });
    expect(await judgeIdentity(open, notes)).toEqual({ kind: 'unchecked' });
    expect(native.writeNotesAct).toHaveBeenCalledTimes(1);

    const sealed = await read(null);
    expect(await judgeIdentity(sealed.open, sealed.notes)).toEqual({ kind: 'unchecked' });
    await recordFirstSight(sealed.open, sealed.notes);
    expect(mls.fetchDeviceSignatureKeys).toHaveBeenCalledTimes(3);
  });

  it('records the sight of a report naming nobody too, after the same lookup: a decoy', async () => {
    const { open, notes } = await read(nameless);
    mls.getDeviceId.mockReturnValue('my-phone');
    mls.fetchDeviceSignatureKeys.mockResolvedValue({ kind: 'keys', keys: [new Uint8Array([9])] });
    keepsNote(sighted);
    await recordFirstSight(open, notes);
    // The route is asked as for a signed report, about this phone itself.
    expect(mls.fetchDeviceSignatureKeys).toHaveBeenCalledWith('root', 'my-phone');
    expect(native.writeNotesAct.mock.calls[0][2]).toEqual({ kind: 'message', text: sighted });
    expect(notes.checks).toEqual([{ seq: 0, account: 'root', check: { anonymous: true } }]);

    // Once there, the walk neither writes nor asks the server anything.
    const seen = await read(identified, [{ account: 'bob', text: check('AQ==') }]);
    await recordFirstSight(seen.open, seen.notes);
    expect(mls.fetchDeviceSignatureKeys).toHaveBeenCalledTimes(1);
    expect(native.writeNotesAct).toHaveBeenCalledTimes(1);
    expect(await judgeIdentity(open, notes)).toEqual({ kind: 'anonymous' });
  });

  it('writes the anonymous note only when its decoy was answered, as a signed report does', async () => {
    const { open, notes } = await read(nameless);
    mls.getDeviceId.mockReturnValue('my-phone');
    mls.fetchDeviceSignatureKeys.mockResolvedValueOnce({ kind: 'unanswered', detail: 'offline' });
    await recordFirstSight(open, notes);
    expect(native.writeNotesAct).not.toHaveBeenCalled();
    expect(notes.checks).toEqual([]);
  });

  it('asks the name under the scheme, about the signer or - naming nobody - this account', async () => {
    api.readSignerName.mockResolvedValue('Sam');
    const signed = await read(identified);
    expect(await signerNameOf(signed.open)).toBe('Sam');
    expect(api.readSignerName).toHaveBeenLastCalledWith(signed.open.id, 'ana');
    const { open } = await read(nameless);
    expect(await signerNameOf(open)).toBeNull();
    expect(api.readSignerName).toHaveBeenLastCalledWith(open.id, 'root');
  });
});

describe("the referents' notes", () => {
  // Every write reads the chain and the dossier again before the notes: they stand still here.
  beforeEach(() => native.syncDossier.mockResolvedValue({ view: dossier(), giveBack: [] }));

  it('opens with the first note, read back from the notes log, never the dossier', async () => {
    const notes = new DossierNotes(await opened());
    servesNotes([], notesView());
    await notes.sync();
    expect(await notes.upkeep()).toBe(0);

    native.writeNotesAct.mockResolvedValueOnce('opened');
    api.appendNoteEntry.mockResolvedValueOnce({ length: 1 });
    servesNotes(
      ['opened'],
      notesView({
        length: 1,
        open: true,
        holdsKey: true,
        texts: [{ seq: 0, account: 'root', text: SAID }],
      })
    );
    await notes.add('bonjour');

    expect(native.writeNotesAct.mock.calls[0][2]).toEqual({ kind: 'message', text: SAID });
    expect(api.appendNoteEntry).toHaveBeenCalledWith(notes.dossier.id, 'opened');
    expect(api.appendDossierEntry).not.toHaveBeenCalled();
    expect(notes.notes).toEqual([{ kind: 'message', seq: 0, account: 'root', text: 'bonjour' }]);
  });

  it('changes the notes key once somebody left, before the note', async () => {
    const notes = new DossierNotes(await opened());
    servesNotes(['opened'], notesView({ length: 1, open: true, holdsKey: true, needsRekey: true }));
    await notes.sync();
    native.writeNotesAct.mockResolvedValueOnce('rekey').mockResolvedValueOnce('note');
    servesNotes(['opened', 'rekey'], notesView({ length: 2, open: true, holdsKey: true }));
    servesNotes(['opened', 'rekey', 'note'], notesView({ length: 3, open: true, holdsKey: true }));

    await notes.add('bonjour');
    expect(native.writeNotesAct.mock.calls.map((c) => c[2].kind)).toEqual(['rekey', 'message']);
  });

  it('reads the dossier again when the notes quote one newer than this phone holds', async () => {
    const notes = new DossierNotes(await opened());
    api.readNotes.mockResolvedValueOnce({ entries: ['opened'] });
    native.syncNotes
      .mockRejectedValueOnce(new VssError('chain-behind'))
      .mockResolvedValueOnce({ view: notesView({ length: 1, open: true }), giveBack: [] });
    servesDossier(['report', 'message'], dossier({ length: 2 }));

    await notes.sync();
    expect(native.syncDossier).toHaveBeenCalledTimes(2);
    expect(notes.view?.length).toBe(1);
  });

  it('hands back lost notes once, then says the loss', async () => {
    const notes = new DossierNotes(await opened());
    servesNotes([], notesView(), ['n0']);
    api.restoreNoteEntries.mockResolvedValueOnce({ length: 1 });
    servesNotes([], notesView(), ['n0']);

    await notes.sync();
    expect(api.restoreNoteEntries).toHaveBeenCalledTimes(1);
    expect(api.restoreNoteEntries).toHaveBeenCalledWith(notes.dossier.id, ['n0']);
    expect(notes.lost).toBe(true);
  });

  it('keeps a note whose answer was lost and sends the same bytes again', async () => {
    const notes = new DossierNotes(await opened());
    servesNotes(['opened'], notesView({ length: 1, open: true, holdsKey: true }));
    await notes.sync();
    native.writeNotesAct.mockResolvedValueOnce('note');
    api.appendNoteEntry.mockRejectedValueOnce(new ApiRefusalError(502, null, 'lost'));

    await expect(notes.add('bonjour')).rejects.toBeInstanceOf(InDoubt);
    expect(notes.pending?.entry).toBe('note');
    api.appendNoteEntry.mockResolvedValueOnce({ length: 2 });
    servesNotes(['opened', 'note'], notesView({ length: 2, open: true, holdsKey: true }));
    await notes.retry();

    expect(native.writeNotesAct).toHaveBeenCalledTimes(1);
    expect(api.appendNoteEntry.mock.calls.map((c) => c[1])).toEqual(['note', 'note']);
    expect(notes.pending).toBeNull();
  });
});

describe('a destroyed dossier does not stay on this phone', () => {
  /** What the server lists: each id under a generation. */
  const listed = (...ids: string[]) => ids.map((id) => ({ id, generation: '7' }));
  const team = () => new Team(SCHEME);
  const hex = () => new Team(SCHEME).hex;

  beforeEach(() => {
    referentSession.account = 'root';
    referentSession.device = 'dev1';
    api.listDossiers.mockResolvedValue([]);
    api.listDestroyed.mockResolvedValue([]);
    native.forgetLedger.mockResolvedValue([]);
    // The server settles everything it is asked to, unless a test says otherwise.
    api.ackDestroyed.mockImplementation(async (_s: string, _d: string, refs: { id: string }[]) =>
      refs.map((r) => r.id)
    );
  });

  it('is forgotten, then confirmed, when the server answers 410 for it', async () => {
    const open = new OpenDossier(team(), 'd1');
    api.readDossier.mockRejectedValueOnce(new ApiRefusalError(410, 'destroyed', 'gone'));
    api.listDestroyed.mockResolvedValueOnce(listed('d1'));
    await expect(open.sync()).rejects.toBeInstanceOf(ApiRefusalError);
    expect(api.ackDestroyed).toHaveBeenCalledExactlyOnceWith(SCHEME, 'dev1', listed('d1'));
    expect(native.dropDossiers).toHaveBeenCalledExactlyOnceWith(hex(), ['d1'], []);
  });

  it('is not forgotten on a 410 that does not say destroyed', async () => {
    const open = new OpenDossier(team(), 'd1');
    api.readDossier.mockRejectedValueOnce(new ApiRefusalError(410, 'something-else', 'gone'));
    await expect(open.sync()).rejects.toBeInstanceOf(ApiRefusalError);
    expect(native.dropDossiers).not.toHaveBeenCalled();
  });

  it('is NEVER forgotten on a 404, a transport failure or a server error: only the server list destroys', async () => {
    const open = new OpenDossier(team(), 'd1');
    for (const failure of [
      new ApiRefusalError(404, null, 'gone'),
      new TypeError('Failed to fetch'),
      new ApiRefusalError(503, null, 'down'),
    ]) {
      api.readDossier.mockRejectedValueOnce(failure);
      await expect(open.sync()).rejects.toBe(failure);
    }
    expect(native.dropDossiers).not.toHaveBeenCalled();
    expect(api.ackDestroyed).not.toHaveBeenCalled();
  });

  it('forgets exactly the ids the server names, and nothing a list merely lacks', async () => {
    const desk = new Desk(team());
    // After a restore the list may be empty: held dossiers are not named, so none is touched.
    await desk.list();
    expect(native.dropDossiers).not.toHaveBeenCalled();
    api.listDossiers.mockResolvedValueOnce([{ id: 'kept' }]);
    api.listDestroyed.mockResolvedValueOnce(listed('x', 'y'));
    await desk.list();
    expect(api.listDestroyed).toHaveBeenLastCalledWith(SCHEME, 'dev1', '');
    expect(api.ackDestroyed).toHaveBeenCalledExactlyOnceWith(SCHEME, 'dev1', listed('x', 'y'));
    expect(native.dropDossiers).toHaveBeenCalledExactlyOnceWith(hex(), ['x', 'y'], []);
  });

  it('notes the ids in the ledger BEFORE it confirms them, and drops only after', async () => {
    const order: string[] = [];
    native.forgetLedger.mockImplementation(async (_h: string, note: string[]) => {
      if (note.length > 0) order.push('note');
      return [];
    });
    api.ackDestroyed.mockImplementation(async (_s: string, _d: string, refs: { id: string }[]) => {
      order.push('ack');
      return refs.map((r) => r.id);
    });
    native.dropDossiers.mockImplementation(async () => order.push('drop'));
    api.listDestroyed.mockResolvedValueOnce(listed('x'));
    await new Desk(team()).list();
    expect(order).toEqual(['note', 'ack', 'drop']);
    expect(native.forgetLedger).toHaveBeenCalledWith(hex(), ['x']);
  });

  it('keeps a dossier the server did not settle (re-added since the list): only what it confirms is dropped', async () => {
    api.listDestroyed.mockResolvedValueOnce(listed('x', 'y'));
    api.ackDestroyed.mockResolvedValueOnce(['x']);
    await new Desk(team()).list();
    expect(native.dropDossiers).toHaveBeenCalledExactlyOnceWith(hex(), ['x'], ['y']);
  });

  it('drops nothing when the server confirms nothing', async () => {
    api.listDestroyed.mockResolvedValueOnce(listed('x'));
    api.ackDestroyed.mockResolvedValueOnce([]);
    await new Desk(team()).list();
    expect(native.dropDossiers).toHaveBeenCalledExactlyOnceWith(hex(), [], ['x']);
  });

  it('retries a failed drop from the ledger, first: dropped when gone, kept when it is read again', async () => {
    // A drop failed after the confirmation: the ledger still holds both.
    native.forgetLedger.mockResolvedValue(['gone', 'back', 'destroyed']);
    api.probeReader.mockImplementation(async (_s: string, id: string) => {
      if (id === 'gone') throw new ApiRefusalError(404, null, 'gone');
      if (id === 'destroyed') throw new ApiRefusalError(410, 'destroyed', 'gone');
    });
    await new Desk(team()).list();
    expect(native.dropDossiers).toHaveBeenCalledExactlyOnceWith(
      hex(),
      ['gone', 'destroyed'],
      ['back']
    );
    // The probe is asked for THIS device, before anything is asked of the server's list.
    expect(api.probeReader).toHaveBeenCalledWith(SCHEME, 'gone', 'dev1');
    expect(api.probeReader.mock.invocationCallOrder[0]).toBeLessThan(
      api.listDestroyed.mock.invocationCallOrder[0]
    );
    expect(api.readDossier).not.toHaveBeenCalled();
  });

  it('drops a dossier this device was revoked from although a sibling device of the account still reads it', async () => {
    // The lost-response case with two devices of one account: a full read would answer 200 through the
    // sibling, so only the per-device probe (404 for THIS device) may decide.
    native.forgetLedger.mockResolvedValue(['x']);
    api.readDossier.mockResolvedValue({ entries: [], length: 0 });
    api.probeReader.mockRejectedValue(new ApiRefusalError(404, null, 'not a reader'));
    await new Desk(team()).list();
    expect(native.dropDossiers).toHaveBeenCalledExactlyOnceWith(hex(), ['x'], []);
  });

  it('leaves the ledger alone unless the probe itself answers: down, offline, another code', async () => {
    native.forgetLedger.mockResolvedValue(['x', 'y', 'z']);
    api.probeReader
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiRefusalError(503, null, 'down'))
      .mockRejectedValueOnce(new ApiRefusalError(410, 'something-else', 'gone'));
    await new Desk(team()).list();
    expect(native.dropDossiers).not.toHaveBeenCalled();
  });

  it('forgets 300 named dossiers a page at a time: each page confirmed and dropped, the cursor moving on', async () => {
    const all = Array.from({ length: 300 }, (_, n) => String(n).padStart(64, '0'));
    const desk = new Desk(team());
    api.listDestroyed.mockImplementation(async (_id: string, _device: string, after = '') =>
      listed(...all.filter((id) => id > after).slice(0, 256))
    );
    await desk.list();
    expect(native.dropDossiers.mock.calls.map(([, ids]) => ids.length)).toEqual([256, 44]);
    expect(api.ackDestroyed.mock.calls.map(([, , refs]) => refs.length)).toEqual([256, 44]);
    expect(api.listDestroyed.mock.calls.map(([, , after]) => after)).toEqual(['', all[255]]);
  });

  it('stops asking for pages when one could not be forgotten, so a failing phone is not looped on', async () => {
    const all = Array.from({ length: 300 }, (_, n) => String(n).padStart(64, '0'));
    const desk = new Desk(team());
    api.listDestroyed.mockImplementation(async (_id: string, _device: string, after = '') =>
      listed(...all.filter((id) => id > after).slice(0, 256))
    );
    native.dropDossiers.mockRejectedValue(new Error('locked'));
    await desk.list();
    expect(api.listDestroyed).toHaveBeenCalledTimes(1);
  });

  it('forgets nothing while the chain is mid-handover, or for another account than the open space', async () => {
    const t = team();
    const desk = new Desk(t);
    api.listDestroyed.mockResolvedValue(listed('x'));
    t.lost = true;
    await desk.list();
    referentSession.account = 'somebody-else';
    t.lost = false;
    await desk.list();
    expect(native.dropDossiers).not.toHaveBeenCalled();
    expect(native.forgetLedger).not.toHaveBeenCalled();
  });

  it('is no reason to stop the walk: a failure to forget is logged and the list still answers', async () => {
    const desk = new Desk(team());
    api.listDossiers.mockResolvedValueOnce([{ id: 'a' }]);
    api.listDestroyed.mockResolvedValueOnce(listed('x'));
    native.dropDossiers.mockRejectedValueOnce(new Error('locked'));
    await expect(desk.list()).resolves.toBeUndefined();
    expect(desk.rows).toEqual([{ id: 'a' }]);
    api.listDestroyed.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(desk.list()).resolves.toBeUndefined();
  });

  it('forgets nothing when the list could not be read', async () => {
    const desk = new Desk(team());
    api.listDossiers.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(desk.list()).rejects.toBeInstanceOf(TypeError);
    expect(api.listDestroyed).not.toHaveBeenCalled();
  });
});

describe('a retired scheme does not stay on this phone', () => {
  const OLD = '08080808-0808-0808-0808-080808080808';
  const gone = () => new ApiRefusalError(410, 'retired-scheme', 'gone');

  beforeEach(() => {
    native.unlock.mockResolvedValue({ device: 'cd'.repeat(32), created: false });
    native.forgetScheme.mockReset();
    anonymous.readScheme.mockReset();
  });

  it('wipes what is held when a scheme read answers 410 retired-scheme', async () => {
    await referentSession.open('root', {} as never);
    anonymous.readScheme.mockRejectedValueOnce(gone());
    await expect(new Team(OLD).sync()).rejects.toThrow('gone');
    expect(native.forgetScheme).toHaveBeenCalledWith('root', dispositifHex(OLD));
  });

  it('asks about the held schemes no longer listed, and wipes on that answer alone', async () => {
    await referentSession.open('root', {} as never);
    const [old, absent] = [dispositifHex(OLD), '09'.repeat(16)];
    native.heldSchemes.mockResolvedValueOnce([dispositifHex(SCHEME), old, absent]);
    anonymous.readScheme
      .mockRejectedValueOnce(gone())
      .mockRejectedValueOnce(new ApiRefusalError(404, null, 'absent'));
    await forgetRetiredSchemes([SCHEME]);
    expect(anonymous.readScheme.mock.calls).toEqual([[OLD], [dispositifUuid(absent)]]);
    expect(native.forgetScheme.mock.calls).toEqual([['root', old]]);
  });
});
