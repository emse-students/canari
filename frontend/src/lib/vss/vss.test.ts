/**
 * The depositor's side against the BUILT core and a case written by `mls-core`
 * (`vss::vectors::write_depositor`): real signatures and seals, a server played in memory.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { fromBase64 } from '$lib/utils/hex';
import { TransportFailureError } from '$lib/utils/transportFailure';
import * as wasm from '$lib/wasm/mls_wasm.js';
import * as api from './anonymousApi';
import { decodeMessage, decodeReport } from './content';
import { fileReport, isStale, sealReport, type Filing } from './deposit';
import { readSignedDocument } from './document';
import { VssError } from './engine';
import { sha256Hex } from './hash';
import { OwnDossier } from './ownDossier.svelte';
import { loadScheme, peopleReading, phonesBlocked } from './scheme';

vi.mock('$lib/mls-client/mlsWasmLoader', async () => ({
  loadMlsWasmModule: async () => import('$lib/wasm/mls_wasm.js'),
}));
vi.mock('./anonymousApi', async (original) => ({
  ...(await original<typeof import('./anonymousApi')>()),
  readScheme: vi.fn(),
  readDocument: vi.fn(),
  readLog: vi.fn(),
  appendEntry: vi.fn(),
  fileEntry: vi.fn(),
  askChallenge: vi.fn(),
}));

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)));
const CASE: {
  dispositif: string;
  document: string;
  chain: string[];
  code: string;
  entries: string[];
  dossier: string;
} = JSON.parse(read('../../../mls-core/tests/fixtures/vss-depositor.json').toString());
const ID = '07070707-0707-0707-0707-070707070707';
const MEMBER = 'd82cd226'.repeat(8);
/** The chain when the report was filed: Cleo came after. */
const BEFORE_CLEO = CASE.chain.slice(0, 4);

let chain: string[];
let log: string[];

beforeAll(() => {
  // A test may load the module before the screens do; the loader is the app's own everywhere else.
  wasm.initSync({ module: read('../wasm/mls_wasm_bg.wasm') });
});

beforeEach(() => {
  chain = [...CASE.chain];
  log = [...CASE.entries];
  vi.mocked(api.readScheme).mockImplementation(async (id) => ({
    id,
    chain: [...chain],
    document: CASE.document,
  }));
  vi.mocked(api.readDocument).mockResolvedValue(CASE.document);
  vi.mocked(api.readLog).mockImplementation(async (access, from = 0) => {
    if (access.locator !== wasm.VssCode.parse(CASE.code).locator()) throw refusal(404, null);
    return { dispositif: ID, id: CASE.dossier, entries: log.slice(from), length: log.length };
  });
  vi.mocked(api.appendEntry).mockImplementation(async (_access, entry) => void log.push(entry));
});

const refusal = (status: number, code: string | null) =>
  new ApiRefusalError(status, code, 'refused');

describe('the signed list of referents', () => {
  it('names everybody from the signed document, the root first', async () => {
    const scheme = await loadScheme(ID);
    expect(scheme.people.map((p) => [p.account, p.root])).toEqual([
      ['root', true],
      ['ana', false],
      ['bob', false],
      ['cleo', false],
    ]);
    expect(scheme.form?.document.names.ana).toBe('Ana Exemple');
    expect(scheme.demonstration).toBe(true);
  });

  it('refuses another text than the one signed', async () => {
    vi.mocked(api.readScheme).mockResolvedValue({
      id: ID,
      chain,
      document: CASE.document.replace('Ana', 'Eve'),
    });
    await expect(loadScheme(ID)).rejects.toEqual(new VssError('document'));
  });

  it('refuses a list somebody changed', async () => {
    const bent = fromBase64(chain[1]);
    bent[60] ^= 1;
    chain[1] = btoa(String.fromCharCode(...bent));
    await expect(loadScheme(ID)).rejects.toMatchObject({ name: 'VssError' });
  });

  it('asks about the phones an exclusion blocks by accident, and only those', async () => {
    chain = BEFORE_CLEO;
    const { people, referents } = await loadScheme(ID);
    // Ana alone brought Bob.
    const blocked = phonesBlocked(people, ['ana'], referents.readers(['ana'], []));
    expect(blocked.map((phone) => phone.account)).toEqual(['bob']);
    const kept = referents.readers(
      ['ana'],
      blocked.map((phone) => phone.id)
    );
    expect(peopleReading(people, kept).map((p) => p.account)).toEqual(['root', 'bob']);
    expect(phonesBlocked(people, ['bob'], referents.readers(['bob'], []))).toEqual([]);
  });
});

describe('the signed document', () => {
  const signed = async (change: (document: Record<string, unknown>) => void) => {
    const document = JSON.parse(CASE.document);
    change(document);
    const text = JSON.stringify(document);
    return readSignedDocument(text, await sha256Hex(new TextEncoder().encode(text)));
  };

  it.each([
    ['a picture', { imageUrl: '/api/media/public/x' }],
    ['a picture in a text', { description: 'Lis ![](https://elsewhere.test/x.png)' }],
    ['a picture by reference', { description: 'Lis ![x][a]\n\n[a]: https://elsewhere.test/x.png' }],
    ['HTML in a text', { description: 'Lis <img src="https://elsewhere.test/x.png">' }],
    ['a mention, asked for under the account', { description: `Voir @[${MEMBER}]` }],
    ['a mention as a link', { description: `[Ana](#mention-${MEMBER})` }],
    ['a mention in disguise', { description: `[Ana](&#35;mention-${MEMBER})` }],
    ['a scale that never ends', { type: 'linear_scale', scale: { min: 0, max: 1e9 } }],
    ['a condition on the profile', { showIf: { promo: { values: [2024] } } }],
  ])('refuses %s, which a server would learn of', async (_what, change) => {
    const asked = signed((document) => Object.assign((document.questions as object[])[0], change));
    await expect(asked).rejects.toEqual(new VssError('document'));
  });

  it('takes ordinary prose and links', async () => {
    const text =
      'Un **texte**, une [page](https://ailleurs.test), #metoo, ecrire a a@b.test ou 3 < 4.';
    await expect(
      signed((document) =>
        Object.assign((document.questions as object[])[0], { description: text })
      )
    ).resolves.toBeTruthy();
  });

  it.each([
    ['no retention', { retentionYears: 0 }],
    ['a retention of a century', { retentionYears: 100 }],
    ['half a year', { retentionYears: 0.5 }],
    ['a retention that is no number', { retentionYears: '5' }],
    ['no delay', { eraseDelayDays: 0 }],
    ['a delay of a decade', { eraseDelayDays: 3650 }],
  ])(
    'refuses %s, which would make a dossier last for ever or vanish at once',
    async (_what, change) => {
      await expect(signed((document) => Object.assign(document, change))).rejects.toEqual(
        new VssError('document')
      );
    }
  );

  it('takes the numbers the referents chose, and defaults them when an old document has none', async () => {
    const chosen = await signed((document) =>
      Object.assign(document, { retentionYears: 8, eraseDelayDays: 30 })
    );
    expect([chosen.retentionYears, chosen.eraseDelayDays]).toEqual([8, 30]);
    const old = await signed((document) => {
      delete document.retentionYears;
      delete document.eraseDelayDays;
    });
    expect([old.retentionYears, old.eraseDelayDays]).toEqual([5, 14]);
  });

  it('says to update for a later version', async () => {
    await expect(signed((document) => (document.v = 2))).rejects.toEqual(
      new VssError('update-required')
    );
  });
});

describe('filing a report', () => {
  let kept: string[];

  beforeEach(() => {
    kept = [];
    vi.mocked(api.readLog).mockImplementation(async () => {
      if (kept.length === 0) throw refusal(404, null);
      return { dispositif: ID, id: CASE.dossier, entries: kept, length: kept.length };
    });
    vi.mocked(api.fileEntry).mockReset();
    vi.mocked(api.fileEntry).mockImplementation(async (_id, { entry }) => void (kept = [entry]));
    vi.mocked(api.askChallenge).mockReset();
    vi.mocked(api.askChallenge).mockResolvedValue({ challenge: btoa('terms'), bits: 8 });
  });

  const seal = async () => {
    const code = wasm.VssCode.generate();
    const scheme = await loadScheme(ID);
    const report = { answers: { q1: 'talk', q2: 'Une phrase.' } };
    const entry = await sealReport(scheme, code, report, { excluded: ['bob'], kept: [] });
    const filing: Filing = { entry, inDoubt: false };
    return { code, entry, filing };
  };

  it('seals to everybody but those kept out, and its author reads it back', async () => {
    const { code, entry, filing } = await seal();
    await fileReport(ID, filing, code);
    expect(filing.inDoubt).toBe(false);
    const [, sent] = vi.mocked(api.fileEntry).mock.calls[0];
    expect(sent.entry).toBe(entry);
    expect(sent.nonce).toMatch(/^[0-9a-f]{16}$/);
    expect(atob(entry)).not.toContain('Une phrase.');
    expect(api.askChallenge).toHaveBeenCalledWith(
      ID,
      await sha256Hex(fromBase64(entry) as Uint8Array<ArrayBuffer>)
    );
  });

  it('pays again for the same entry when the price rose', async () => {
    const { code, entry, filing } = await seal();
    vi.mocked(api.fileEntry).mockRejectedValueOnce(refusal(409, 'price-rose'));
    await fileReport(ID, filing, code);
    expect(api.askChallenge).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.fileEntry).mock.calls.map(([, d]) => d.entry)).toEqual([entry, entry]);
  });

  it('never seals again on its own when the list of referents changed', async () => {
    const { code, filing } = await seal();
    vi.mocked(api.fileEntry).mockRejectedValue(refusal(409, 'broken-chain'));
    const e = await fileReport(ID, filing, code).catch((e) => e);
    expect(isStale(e)).toBe(true);
    expect(filing.inDoubt).toBe(false);
    expect(api.fileEntry).toHaveBeenCalledOnce();
  });

  it('stops working when the screen is left', async () => {
    const { code, filing } = await seal();
    vi.mocked(api.askChallenge).mockResolvedValue({ challenge: btoa('terms'), bits: 24 });
    const left = new AbortController();
    const sending = fileReport(ID, filing, code, left.signal);
    left.abort();
    await expect(sending).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.fileEntry).not.toHaveBeenCalled();
  });
});

describe('a report that may have arrived', () => {
  const entry = btoa('sealed');
  const code = () => wasm.VssCode.generate();

  beforeEach(() => {
    vi.mocked(api.askChallenge).mockReset();
    vi.mocked(api.askChallenge).mockResolvedValue({ challenge: btoa('terms'), bits: 1 });
    vi.mocked(api.fileEntry).mockReset();
  });

  it.each([
    ['a lost answer', new TransportFailureError('cut')],
    ['a service that died after writing', refusal(503, 'unavailable')],
  ])('stays in doubt after %s, whatever a busy service says next', async (_what, failure) => {
    const filing: Filing = { entry, inDoubt: false };
    vi.mocked(api.fileEntry).mockRejectedValueOnce(failure);
    await expect(fileReport(ID, filing, code())).rejects.toBe(failure);
    expect(filing.inDoubt).toBe(true);
    vi.mocked(api.fileEntry).mockRejectedValueOnce(refusal(429, 'too-many'));
    await expect(fileReport(ID, filing, code())).rejects.toMatchObject({ status: 429 });
    expect(filing.inDoubt).toBe(true);
    vi.mocked(api.askChallenge).mockRejectedValueOnce(refusal(503, 'unavailable'));
    await expect(fileReport(ID, filing, code())).rejects.toMatchObject({ status: 503 });
    expect(filing.inDoubt).toBe(true);
    // The server looked for it, and would never take it any more.
    vi.mocked(api.fileEntry).mockRejectedValueOnce(refusal(409, 'broken-chain'));
    await expect(fileReport(ID, filing, code())).rejects.toMatchObject({ status: 409 });
    expect(filing.inDoubt).toBe(false);
  });

  it('is in no doubt when it was never sent', async () => {
    const filing: Filing = { entry, inDoubt: false };
    vi.mocked(api.askChallenge).mockRejectedValueOnce(refusal(503, 'unavailable'));
    await expect(fileReport(ID, filing, code())).rejects.toMatchObject({ status: 503 });
    vi.mocked(api.fileEntry).mockRejectedValueOnce(refusal(429, 'too-many'));
    await expect(fileReport(ID, filing, code())).rejects.toMatchObject({ status: 429 });
    expect(filing.inDoubt).toBe(false);
  });

  it('does not believe a yes it cannot read back', async () => {
    const filing: Filing = { entry, inDoubt: false };
    vi.mocked(api.fileEntry).mockResolvedValue();
    await expect(fileReport(ID, filing, code())).rejects.toEqual(new VssError('dropped'));
    expect(filing.inDoubt).toBe(true);
  });

  it('refuses a price no honest server asks', async () => {
    vi.mocked(api.askChallenge).mockResolvedValue({ challenge: btoa('terms'), bits: 25 });
    await expect(fileReport(ID, { entry, inDoubt: false }, code())).rejects.toEqual(
      new VssError('refused')
    );
  });
});

describe('coming back with the code', () => {
  it('reads the report, the talk and who joined', async () => {
    const own = await OwnDossier.open(CASE.code.toLowerCase().replaceAll('-', ' '));
    expect(own.report?.answers).toEqual({ q1: 'talk', q2: 'Une blague de trop.' });
    expect(own.talk).toEqual([
      { kind: 'message', seq: 1, account: 'ana', text: 'Bonjour, merci de votre confiance.' },
      { kind: 'arrival', seq: 2, account: 'cleo' },
      { kind: 'message', seq: 3, account: null, text: 'Merci a vous.' },
    ]);
    expect(peopleReading(own.scheme.people, own.readers)).toHaveLength(4);
    expect(own.forked).toBe(false);
  });

  it('refuses a mistyped code before anything is sent', async () => {
    vi.mocked(api.readLog).mockClear();
    const bent = CASE.code.startsWith('0') ? `1${CASE.code.slice(1)}` : `0${CASE.code.slice(1)}`;
    await expect(OwnDossier.open(bent)).rejects.toEqual(new VssError('bad-code'));
    expect(api.readLog).not.toHaveBeenCalled();
  });

  it('refuses somebody else report served in its place', async () => {
    vi.mocked(api.readLog).mockResolvedValue({
      dispositif: ID,
      id: CASE.dossier,
      entries: CASE.entries,
      length: CASE.entries.length,
    });
    const other = wasm.VssCode.generate().text();
    await expect(OwnDossier.open(other)).rejects.toEqual(new VssError('refused'));
  });

  it('writes, and reads its own message back', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.send('Je reviens.');
    expect(own.talk.at(-1)).toMatchObject({ account: null, text: 'Je reviens.' });
    expect(atob(log.at(-1)!)).not.toContain('Je reviens.');
  });

  it('does not flag a fresh open, a refresh with nothing new, or a normal append', async () => {
    const own = await OwnDossier.open(CASE.code);
    expect(own.tailCut).toBe(false);
    await own.refresh();
    expect(own.tailCut).toBe(false);
    await own.send('Je reviens.');
    await own.refresh();
    expect(own.tailCut).toBe(false);
    expect(own.talk.at(-1)).toMatchObject({ text: 'Je reviens.' });
  });

  it('flags a log served with its tail cut, and keeps what was seen', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.send('Je reviens.');
    const seen = own.talk.length;
    log.pop();
    await own.refresh();
    expect(own.tailCut).toBe(true);
    expect(own.talk).toHaveLength(seen);
    // Sticky: the server serving the whole log again does not make the page forget it was cut.
    log.push('x');
    await own.refresh();
    expect(own.tailCut).toBe(true);
  });

  it('flags a log served with another entry where the last one seen was', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.send('Je reviens.');
    log[log.length - 1] = btoa('another end');
    await own.refresh();
    expect(own.tailCut).toBe(true);
  });

  it('looks for a message whose answer was lost before sending it again', async () => {
    const own = await OwnDossier.open(CASE.code);
    vi.mocked(api.appendEntry).mockImplementationOnce(async (_access, entry) => {
      log.push(entry);
      throw new TransportFailureError('cut');
    });
    await expect(own.send('Une fois.')).rejects.toBeInstanceOf(TransportFailureError);
    await own.send('Une fois.');
    const told = own.talk.filter((line) => line.kind === 'message' && line.text === 'Une fois.');
    expect(told).toHaveLength(1);
  });

  it('decides again when somebody wrote first, and gives up when nobody did', async () => {
    const own = await OwnDossier.open(CASE.code);
    const other = await OwnDossier.open(CASE.code);
    await other.send('Depuis un autre appareil.');
    vi.mocked(api.appendEntry).mockImplementation(async (_access, entry) => {
      const seq = new DataView(fromBase64(entry).buffer).getUint32(4 + 21 + 16 + 32);
      if (seq !== log.length) throw refusal(409, 'broken-chain');
      log.push(entry);
    });
    await own.send('Moi aussi.');
    expect(own.talk.at(-1)).toMatchObject({ text: 'Moi aussi.' });

    vi.mocked(api.appendEntry).mockRejectedValue(refusal(409, 'broken-chain'));
    await expect(own.send('Encore.')).rejects.toMatchObject({ code: 'broken-chain' });
  });

  it('keeps somebody out of what comes next', async () => {
    const own = await OwnDossier.open(CASE.code);
    expect(own.readersWithout('cleo', [])).toHaveLength(3);
    await own.exclude('cleo', []);
    expect(own.excluded).toEqual(['cleo']);
    expect(peopleReading(own.scheme.people, own.readers).map((p) => p.account)).toEqual([
      'root',
      'ana',
      'bob',
    ]);
    const sent = log.length;
    await own.exclude('cleo', []);
    expect(log).toHaveLength(sent);
  });

  it('seals nothing to somebody the screen did not show', async () => {
    // Cleo is in post and was not handed the key yet: she is listed all the same.
    log = CASE.entries.slice(0, 2);
    const listed = await OwnDossier.open(CASE.code);
    expect(peopleReading(listed.scheme.people, listed.readers)).toHaveLength(4);

    // She joins between two looks at the list.
    chain = [...BEFORE_CLEO];
    const own = await OwnDossier.open(CASE.code);
    expect(peopleReading(own.scheme.people, own.readers)).toHaveLength(3);
    chain = [...CASE.chain];
    vi.mocked(api.appendEntry).mockRejectedValueOnce(refusal(409, 'broken-chain'));
    const sent = log.length;
    await expect(own.send('Un mot.')).rejects.toEqual(new VssError('readers-changed'));
    expect(log).toHaveLength(sent);
    expect(peopleReading(own.scheme.people, own.readers)).toHaveLength(4);
    await own.send('Un mot.');
    expect(own.talk.at(-1)).toMatchObject({ text: 'Un mot.' });
  });

  it('does not believe a yes that the log denies', async () => {
    const own = await OwnDossier.open(CASE.code);
    vi.mocked(api.appendEntry).mockResolvedValue();
    await expect(own.exclude('cleo', [])).rejects.toEqual(new VssError('dropped'));
    expect(own.excluded).toEqual([]);
    await expect(own.send('Perdu.')).rejects.toEqual(new VssError('dropped'));
  });

  it('refuses a list of referents shorter than the one it holds', async () => {
    log = CASE.entries.slice(0, 2);
    const own = await OwnDossier.open(CASE.code);
    chain = [...BEFORE_CLEO];
    await expect(own.refresh()).rejects.toEqual(new VssError('chain-behind'));
    expect(peopleReading(own.scheme.people, own.readers)).toHaveLength(4);
  });

  describe('replacing the code', () => {
    let known: string;
    const open = async () => {
      known = wasm.VssCode.parse(CASE.code).locator();
      vi.mocked(api.readLog).mockImplementation(async (access, from = 0) => {
        if (access.locator !== known) throw refusal(404, null);
        return { dispositif: ID, id: CASE.dossier, entries: log.slice(from), length: log.length };
      });
      const own = await OwnDossier.open(CASE.code);
      const next = await own.drawCode();
      const fresh = next.locator();
      return { own, next, land: (entry: string) => (log.push(entry), (known = fresh)) };
    };

    it.each([
      ['the answer was lost', new TransportFailureError('cut')],
      ['the service died after writing', refusal(503, 'unavailable')],
    ])('finds its report under the new code when %s', async (_what, failure) => {
      const { own, next, land } = await open();
      vi.mocked(api.appendEntry).mockImplementationOnce(async (_access, entry) => {
        land(entry);
        throw failure;
      });
      await own.replaceCode(next);
      expect(own.codeInDoubt).toBe(false);
      expect(own.report?.answers).toEqual({ q1: 'talk', q2: 'Une blague de trop.' });
      await own.send('Avec le nouveau code.');
      expect(own.talk.at(-1)).toMatchObject({ text: 'Avec le nouveau code.' });
    });

    it('keeps both codes in play until one is known to open', async () => {
      const { own, next, land } = await open();
      const busy = refusal(503, 'unavailable');
      vi.mocked(api.appendEntry).mockImplementationOnce(async (_access, entry) => {
        land(entry);
        // The service is gone for the question that would settle it, too.
        vi.mocked(api.readLog).mockRejectedValueOnce(busy);
        throw busy;
      });
      await expect(own.replaceCode(next)).rejects.toBe(busy);
      expect(own.codeInDoubt).toBe(true);
      // Nothing is refused for good until the new code was tried.
      vi.mocked(api.appendEntry).mockRejectedValueOnce(refusal(429, 'too-many'));
      await expect(own.replaceCode(next)).rejects.toMatchObject({ status: 429 });
      expect(own.codeInDoubt).toBe(true);
      vi.mocked(api.appendEntry).mockRejectedValueOnce(refusal(404, null));
      await own.replaceCode(next);
      expect(own.codeInDoubt).toBe(false);
      expect(own.report).not.toBeNull();
    });

    it('never calls done a change the log does not show', async () => {
      const { own, next } = await open();
      vi.mocked(api.appendEntry).mockResolvedValue();
      await expect(own.replaceCode(next)).rejects.toEqual(new VssError('dropped'));
      // Serving the report under the new code proves nothing without the change in it.
      known = next.locator();
      await expect(own.replaceCode(next)).rejects.toEqual(new VssError('refused'));
      expect(own.codeInDoubt).toBe(true);
    });

    it('is in no doubt when the server refused at once', async () => {
      const { own, next } = await open();
      vi.mocked(api.appendEntry).mockRejectedValueOnce(refusal(429, 'too-many'));
      await expect(own.replaceCode(next)).rejects.toMatchObject({ status: 429 });
      expect(own.codeInDoubt).toBe(false);
    });
  });
});

describe('the life of the report, against the built core', () => {
  it('starts received, with the default numbers an old document gets', async () => {
    const own = await OwnDossier.open(CASE.code);
    expect(own.caseView).toMatchObject({
      state: 'received',
      erasePending: false,
      consentOpen: false,
    });
    expect(own.document.retentionYears).toBe(5);
    expect(own.document.eraseDelayDays).toBe(14);
  });

  it('withdraws once, and says so in the talk', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.withdraw();
    expect(own.caseView.state).toBe('withdrawn');
    expect(own.talk.at(-1)).toMatchObject({ kind: 'life', event: 'withdraw', account: null });
    const length = log.length;
    // Nothing is written for a dossier that is no longer open to the referents.
    await own.withdraw();
    expect(log).toHaveLength(length);
  });

  it('asks for the erase, takes it back, and each is one entry', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.requestErase();
    expect(own.caseView.erasePending).toBe(true);
    const length = log.length;
    await own.requestErase();
    expect(log).toHaveLength(length);
    await own.cancelErase();
    expect(own.caseView.erasePending).toBe(false);
    expect(own.talk.filter((line) => line.kind === 'life').map((line) => line.event)).toEqual([
      'erase-request',
      'erase-cancel',
    ]);
  });

  it('keeps the withdrawal and the erase apart: withdrawing erases nothing', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.withdraw();
    expect(own.caseView.erasePending).toBe(false);
    await own.requestErase();
    expect(own.caseView).toMatchObject({ state: 'withdrawn', erasePending: true });
  });

  it('gives and takes back a consent, whose scope the talk carries', async () => {
    const own = await OwnDossier.open(CASE.code);
    await own.consent(true, 'le PDF');
    expect(own.caseView.consentOpen).toBe(true);
    const line = own.talk.at(-1);
    expect(line).toMatchObject({ kind: 'life', event: 'consent', text: 'le PDF' });
    // The consent is no message of the talk, whatever its text.
    expect(own.talk.filter((l) => l.kind === 'message').some((l) => l.text === 'le PDF')).toBe(
      false
    );
    const length = log.length;
    await own.consent(true, 'le PDF');
    expect(log).toHaveLength(length);
    await own.consent(false, 'le PDF');
    expect(own.caseView.consentOpen).toBe(false);
  });

  it('draws the weeks the server serves, and none when it serves none', async () => {
    const own = await OwnDossier.open(CASE.code);
    expect(own.weeks).toBeNull();
    vi.mocked(api.readLog).mockImplementationOnce(async (_access, from = 0) => ({
      dispositif: ID,
      id: CASE.dossier,
      entries: log.slice(from),
      length: log.length,
      life: { closedWeek: '2026-12-14', destroyWeek: '2031-12-22', eraseDueWeek: null },
    }));
    await own.refresh();
    expect(own.weeks?.destroyWeek).toBe('2031-12-22');
  });
});

describe('what is sealed', () => {
  it('is unreadable, never empty, from a later version', () => {
    expect(decodeMessage('{"v":2,"text":"x"}')).toBeNull();
    expect(decodeMessage('not json')).toBeNull();
    expect(decodeMessage('{"v":1,"check":{"account":"a","device":"d"}}')).toBeNull();
    expect(decodeMessage('{"v":1,"check":{"account":"a","device":"d","key":null}}')).toEqual({
      kind: 'check',
      check: { account: 'a', device: 'd', key: null },
    });
    // The sight of a report that names nobody: a verdict too, so every dossier gets one.
    expect(decodeMessage('{"v":1,"check":{"anonymous":true}}')).toEqual({
      kind: 'check',
      check: { anonymous: true },
    });
    expect(decodeMessage('{"v":1,"check":{"anonymous":false}}')).toBeNull();
    expect(decodeReport('{"v":1,"answers":[]}')).toBeNull();
  });
});
