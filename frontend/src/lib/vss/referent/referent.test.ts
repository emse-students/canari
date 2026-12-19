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
  lock: vi.fn(),
  unlock: vi.fn(),
}));
const api = vi.hoisted(() => ({
  readDossier: vi.fn(),
  appendDossierEntry: vi.fn(),
  appendTeamEntry: vi.fn(),
  listDossiers: vi.fn(),
  restoreTeamEntries: vi.fn(),
  restoreDossierEntries: vi.fn(),
  readNotes: vi.fn(),
  appendNoteEntry: vi.fn(),
  restoreNoteEntries: vi.fn(),
}));
const anonymous = vi.hoisted(() => ({ readScheme: vi.fn() }));

vi.mock('./native', () => native);
vi.mock('./api', () => api);
vi.mock('../anonymousApi', () => anonymous);
const mls = vi.hoisted(() => ({ fetchDeviceSignatureKeys: vi.fn() }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: { ensureMls: () => mls },
}));

const { DossierNotes, InDoubt, OpenDossier, Team } = await import('./space.svelte');
const { judgeIdentity } = await import('./identity');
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
    texts: [{ seq: 0, account: null, text: JSON.stringify({ v: 1, answers: {} }) }],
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
  const check = (key: string | null) =>
    JSON.stringify({ v: 1, check: { account: 'ana', device: 'phone', key } });
  const text = (seq: number, account: string | null, sealed: string) => ({
    seq,
    account,
    text: sealed,
  });

  beforeEach(() => vi.resetAllMocks());

  it('is checked against the published keys and the verdict recorded, then read from the log', async () => {
    servesDossier(['e0'], dossier({ texts: [text(0, null, identified)] }));
    const open = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    await open.sync();
    expect(open.talk).toEqual([]);

    mls.fetchDeviceSignatureKeys.mockResolvedValueOnce({
      kind: 'keys',
      keys: [new Uint8Array([1])],
    });
    native.identityKey.mockResolvedValueOnce('AQ==').mockResolvedValueOnce('AQ==');
    native.writeDossierAct.mockResolvedValueOnce('e1');
    api.appendDossierEntry.mockResolvedValueOnce({ length: 2 });
    const recorded = dossier({
      length: 2,
      texts: [text(0, null, identified), text(1, 'root', check('AQ=='))],
    });
    servesDossier(['e0', 'e1'], recorded);
    servesDossier(['e0', 'e1'], recorded);
    anonymous.readScheme.mockResolvedValue({ chain: [] });
    native.syncTeam.mockResolvedValue({ view: team(), giveBack: [] });

    const verdict = await judgeIdentity(open);
    expect(native.writeDossierAct.mock.calls[0][2]).toEqual({
      kind: 'message',
      text: check('AQ=='),
    });
    expect(verdict).toEqual({ kind: 'checked', by: 'root', holds: true });
    // A check is no line of the talk, on either side.
    expect(open.talk).toEqual([]);
  });

  it('tells a recorded check that does not hold, and a refusal, without writing', async () => {
    servesDossier(
      ['e0', 'e1'],
      dossier({ texts: [text(0, null, identified), text(1, 'bob', check('AQ=='))] })
    );
    const forged = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    await forged.sync();
    native.identityKey.mockResolvedValueOnce(null);
    expect(await judgeIdentity(forged)).toEqual({ kind: 'checked', by: 'bob', holds: false });

    servesDossier(
      ['e0', 'e1'],
      dossier({ texts: [text(0, null, identified), text(1, 'bob', check(null))] })
    );
    const refused = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    await refused.sync();
    expect(await judgeIdentity(refused)).toEqual({ kind: 'refused', by: 'bob' });
    expect(native.writeDossierAct).not.toHaveBeenCalled();
  });

  it('records nothing when the device published no key, or nobody answered', async () => {
    servesDossier(['e0'], dossier({ texts: [text(0, null, identified)] }));
    const open = new OpenDossier(new Team(SCHEME), 'ef'.repeat(32));
    await open.sync();
    mls.fetchDeviceSignatureKeys
      .mockResolvedValueOnce({ kind: 'keys', keys: [] })
      .mockResolvedValueOnce({ kind: 'unanswered', detail: 'offline' });
    expect(await judgeIdentity(open)).toEqual({ kind: 'unchecked' });
    expect(await judgeIdentity(open)).toEqual({ kind: 'unchecked' });
    expect(native.writeDossierAct).not.toHaveBeenCalled();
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
