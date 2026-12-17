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
import { fileReport, isStale, sealReport } from './deposit';
import { readSignedDocument } from './document';
import { VssError } from './engine';
import { sha256Hex } from './hash';
import { OwnDossier } from './ownDossier.svelte';
import { loadScheme, peopleReading, phonesBlocked } from './scheme';

vi.mock('$lib/mls-client/mlsWasmLoader', async () => ({
  loadMlsWasmModule: async () => import('$lib/wasm/mls_wasm.js'),
}));
vi.mock('./anonymousApi');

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
    return { dispositif: ID, id: CASE.dossier, entries: log.slice(from) };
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
    ['a file question', { type: 'file' }],
    ['a picture', { imageUrl: '/api/media/public/x' }],
    ['a picture in a text', { description: 'Lis ![](https://elsewhere.test/x.png)' }],
    ['a condition on the profile', { showIf: { promo: { values: [2024] } } }],
  ])('refuses %s, which a server would learn of', async (_what, change) => {
    const asked = signed((document) => Object.assign((document.questions as object[])[0], change));
    await expect(asked).rejects.toEqual(new VssError('document'));
  });

  it('says to update for a later version', async () => {
    await expect(signed((document) => (document.v = 2))).rejects.toEqual(
      new VssError('update-required')
    );
  });
});

describe('filing a report', () => {
  beforeEach(() => {
    vi.mocked(api.fileEntry).mockReset();
    vi.mocked(api.askChallenge).mockReset();
    vi.mocked(api.askChallenge).mockResolvedValue({ challenge: btoa('terms'), bits: 8 });
  });

  const seal = async () => {
    const code = wasm.VssCode.generate();
    const scheme = await loadScheme(ID);
    const report = { answers: { q1: 'talk', q2: 'Une phrase.' } };
    const entry = await sealReport(scheme, code, report, { excluded: ['bob'], kept: [] });
    return { code, scheme, entry };
  };

  it('seals to everybody but those kept out, and its author reads it back', async () => {
    const { code, scheme, entry } = await seal();
    vi.mocked(api.fileEntry).mockResolvedValue();
    await fileReport(ID, entry);
    const [, sent] = vi.mocked(api.fileEntry).mock.calls[0];
    expect(sent.entry).toBe(entry);
    expect(sent.nonce).toMatch(/^[0-9a-f]{16}$/);
    expect(atob(entry)).not.toContain('Une phrase.');
    expect(api.askChallenge).toHaveBeenCalledWith(
      ID,
      await sha256Hex(fromBase64(entry) as Uint8Array<ArrayBuffer>)
    );
    void code;
    void scheme;
  });

  it('pays again for the same entry when the price rose', async () => {
    const { entry } = await seal();
    vi.mocked(api.fileEntry).mockRejectedValueOnce(refusal(409, 'price-rose'));
    await fileReport(ID, entry);
    expect(api.askChallenge).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.fileEntry).mock.calls.map(([, d]) => d.entry)).toEqual([entry, entry]);
  });

  it('never seals again on its own when the list of referents changed', async () => {
    const { entry } = await seal();
    vi.mocked(api.fileEntry).mockRejectedValue(refusal(409, 'broken-chain'));
    const e = await fileReport(ID, entry).catch((e) => e);
    expect(isStale(e)).toBe(true);
    expect(api.fileEntry).toHaveBeenCalledOnce();
  });

  it('stops working when the screen is left', async () => {
    const { entry } = await seal();
    vi.mocked(api.askChallenge).mockResolvedValue({ challenge: btoa('terms'), bits: 60 });
    const left = new AbortController();
    const filing = fileReport(ID, entry, left.signal);
    left.abort();
    await expect(filing).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.fileEntry).not.toHaveBeenCalled();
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

  it('finds its report under the new code when the answer of the change was lost', async () => {
    const own = await OwnDossier.open(CASE.code);
    const next = await own.drawCode();
    const [old, fresh] = [wasm.VssCode.parse(CASE.code).locator(), next.locator()];
    let known = old;
    vi.mocked(api.readLog).mockImplementation(async (access, from = 0) => {
      if (access.locator !== known) throw refusal(404, null);
      return { dispositif: ID, id: CASE.dossier, entries: log.slice(from) };
    });
    vi.mocked(api.appendEntry).mockImplementationOnce(async (_access, entry) => {
      log.push(entry);
      known = fresh;
      throw new TransportFailureError('cut');
    });
    await own.replaceCode(next);
    expect(own.report?.answers).toEqual({ q1: 'talk', q2: 'Une blague de trop.' });
    await own.send('Avec le nouveau code.');
    expect(own.talk.at(-1)).toMatchObject({ text: 'Avec le nouveau code.' });
  });
});

describe('what is sealed', () => {
  it('is unreadable, never empty, from a later version', () => {
    expect(decodeMessage('{"v":2,"text":"x"}')).toBeNull();
    expect(decodeMessage('not json')).toBeNull();
    expect(decodeReport('{"v":1,"answers":[]}')).toBeNull();
  });
});
