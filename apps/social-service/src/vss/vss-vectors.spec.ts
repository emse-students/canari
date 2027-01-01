import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VssChain } from './vss-chain';
import { VssRefusal } from './vss-codec';
import { VssDossier } from './vss-dossier';
import { bitsFor, isPaid, isPriceOf, isWork, mintChallenge } from './vss-work';

/**
 * THE SERVER JUDGES AS THE APPS DO. The vectors were written by Rust, and Rust's own suite reads the
 * same file (`frontend/mls-core/src/vss/vectors.rs`): every entry, with the verdict it must get.
 */
const linesOf = (file: string) =>
  readFileSync(join(__dirname, '../../../../frontend/mls-core/tests/fixtures', file), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(' '));
const lines = linesOf('vss-vectors.txt');
const of = (kind: string) => lines.filter(([k]) => k === kind);
const listed = (text: string) => text.slice(1, -1).split(',').filter(Boolean);

/** Some entries of the vectors that stand, and what each is for. */
const NEEDS = [
  'depositor open owed',
  'depositor message ordinary',
  'referent message ordinary',
  'referent admit owed',
  // After his own rekey, which had reached that phone.
  'referent admit idle',
  'depositor exclude owed',
  'referent seal-fault repair',
  'depositor rotate-depositor owed',
];

function verdict(push: () => unknown): string {
  try {
    push();
    return 'applied';
  } catch (e) {
    if (!(e instanceof VssRefusal)) throw e;
    return e.code.startsWith('void:') ? e.code : `error:${e.code}`;
  }
}

const dispositif = of('dispositif')[0][1];
const chain = new VssChain(dispositif);
const chainVerdicts = of('chain').map(([, , hex]) =>
  verdict(() => chain.push(Buffer.from(hex, 'hex')))
);

describe('the vectors shared with mls-core', () => {
  it('gives every chain entry its verdict', () => {
    expect(chainVerdicts.length).toBeGreaterThan(30);
    expect(chainVerdicts).toEqual(of('chain').map(([, v]) => v));
  });

  it('refuses a key nothing can be sealed to, wherever it comes in', () => {
    const told: string[] = [];
    const judged: string[] = [];
    const referents = new VssChain(dispositif);
    let dossier = new VssDossier(dispositif, '');
    for (const [kind, ...words] of linesOf('vss-dead-keys.txt')) {
      if (kind === 'dossier') dossier = new VssDossier(dispositif, words[0]);
      if (kind !== 'chain' && kind !== 'entry') continue;
      const entry = Buffer.from(words[1], 'hex');
      told.push(words[0]);
      judged.push(
        verdict(() => (kind === 'chain' ? referents.push(entry) : dossier.push(referents, entry)))
      );
    }
    expect(judged).toEqual(told);
    expect(judged.filter((v) => v === 'void:Device')).toHaveLength(17);
  });

  it('owes a dossier to the same devices, at every point and for every exclusion', () => {
    const owed = of('owed');
    expect(owed.length).toBeGreaterThan(200);
    for (const [, length, root, excluded, ids] of owed) {
      expect(chain.rootAt(Number(length))).toBe(root);
      expect(
        chain.owed(Number(length), { accounts: new Set(listed(excluded)), kept: new Set() })
      ).toEqual(listed(ids));
    }
  });

  it('gives every dossier entry its verdict, and ends with the same readers', () => {
    const [told, judged]: string[][] = [[], []];
    let dossier = new VssDossier(dispositif, '');
    for (const [kind, ...words] of lines) {
      if (kind === 'dossier') dossier = new VssDossier(dispositif, words[0]);
      if (kind === 'entry') {
        told.push(words[0]);
        judged.push(verdict(() => dossier.push(chain, Buffer.from(words[1], 'hex'))));
      }
      if (kind === 'state') {
        told.push(words.join(' '));
        const { depositor, access, readers } = dossier;
        judged.push(`${depositor} ${access?.locator} [${readers.join(',')}]`);
      }
    }
    expect(told.length).toBeGreaterThan(20);
    expect(judged).toEqual(told);
  });

  it('tells what an entry is for, so a full dossier still takes what must go through', () => {
    const needs: string[] = [];
    let dossier = new VssDossier(dispositif, '');
    for (const [kind, ...words] of lines) {
      if (kind === 'dossier') dossier = new VssDossier(dispositif, words[0]);
      if (kind !== 'entry') continue;
      verdict(() => {
        const { action, room } = dossier.push(chain, Buffer.from(words[1], 'hex'));
        needs.push(`${room.byDepositor ? 'depositor' : 'referent'} ${action.kind} ${room.need}`);
      });
    }
    expect(needs).toEqual(expect.arrayContaining(NEEDS));
    expect(needs.filter((n) => n.includes(' rekey '))).toEqual(['referent rekey forced']);
  });

  it('counts every phone an account ever had, whoever added it', () => {
    const replay = new VssChain(dispositif);
    const joined = new Map<string, number>();
    for (const [, v, hex] of of('chain')) {
      verdict(() => replay.push(Buffer.from(hex, 'hex')));
      const { joined: who } = replay;
      expect(who === null || v === 'applied').toBe(true);
      if (who !== null) joined.set(who, (joined.get(who) ?? 0) + 1);
    }
    // Coopted, added by another, added by that phone, and by its owner; then twice coopted.
    expect(joined.get('ana')).toBe(4);
    expect(joined.get('bob')).toBe(2);
    for (const [who, n] of joined) expect(replay.phonesOf(who)).toBe(n);
  });

  it('counts what an account writes, unless it is root', () => {
    expect(chain.writtenBy('ana').entries).toBeGreaterThan(4);
    expect(chain.writtenBy('friend').entries).toBe(1);
    expect(chain.writtenBy('root').entries).toBe(0);
  });

  it('accepts the work Rust found', () => {
    const [[, challenge, bits, nonce]] = of('work');
    const work = (n: bigint) => isWork(Buffer.from(challenge, 'hex'), n, Number(bits));
    expect(work(BigInt(nonce))).toBe(true);
    expect(work(BigInt(nonce) - 1n)).toBe(false);
  });
});

describe('the notes vectors shared with mls-core', () => {
  it('gives every notes entry its verdict, judged against its main log, and the same readers', () => {
    const notesLines = linesOf('vss-notes-vectors.txt');
    const referents = new VssChain(dispositif);
    for (const [kind, , hex] of notesLines) {
      if (kind === 'chain') verdict(() => referents.push(Buffer.from(hex, 'hex')));
    }
    const [told, judged]: string[][] = [[], []];
    let main = new VssDossier(dispositif, '');
    let notes = new VssDossier(dispositif, '', 'notes');
    for (const [kind, ...words] of notesLines) {
      if (kind === 'dossier') main = new VssDossier(dispositif, words[0]);
      if (kind === 'entry') main.push(referents, Buffer.from(words[1], 'hex'));
      if (kind === 'notes') {
        if (notes.id !== main.id) notes = new VssDossier(dispositif, main.id, 'notes').see(main);
        told.push(words[0]);
        judged.push(verdict(() => notes.push(referents, Buffer.from(words[1], 'hex'))));
      }
      if (kind === 'readers') {
        told.push(words[0]);
        judged.push(`[${notes.readers.join(',')}]`);
      }
    }
    expect(judged).toEqual(told);
    expect(told).toEqual(
      expect.arrayContaining(['void:Readers', 'void:Head', 'error:update-required'])
    );
  });
});

describe('the life cycle vectors shared with mls-core', () => {
  /** The words Rust wrote after each entry: `state:by:years:erase:consent`. */
  const summary = (d: VssDossier) =>
    [
      d.caseState,
      d.caseBy ?? '-',
      d.caseState === 'closed' ? d.retentionYears : 0,
      d.erasePending ? 1 : 0,
      d.consentOpen ? 1 : 0,
    ].join(':');

  it('gives every life cycle entry its verdict and leaves the same state', () => {
    const life = linesOf('vss-life-vectors.txt');
    const referents = new VssChain(dispositif);
    for (const [kind, , hex] of life) {
      if (kind === 'chain') verdict(() => referents.push(Buffer.from(hex, 'hex')));
    }
    const [told, judged]: string[][] = [[], []];
    const needs = new Set<string>();
    let dossier = new VssDossier(dispositif, '');
    for (const [kind, ...words] of life) {
      if (kind === 'dossier') dossier = new VssDossier(dispositif, words[0]);
      if (kind === 'entry') {
        told.push(words[0]);
        judged.push(
          verdict(() => {
            const { action, room } = dossier.push(referents, Buffer.from(words[1], 'hex'));
            needs.add(`${room.byDepositor ? 'depositor' : 'referent'} ${action.kind} ${room.need}`);
          })
        );
      }
      if (kind === 'case') {
        told.push(words[0]);
        judged.push(summary(dossier));
      }
    }
    expect(judged).toEqual(told);
    // A depositor's safeguards always go through while the log has room; the referents' acts wait their turn.
    expect([...needs]).toEqual(
      expect.arrayContaining([
        'referent take-charge ordinary',
        'referent close ordinary',
        'depositor withdraw owed',
        'depositor erase-request owed',
        'depositor erase-cancel owed',
        'depositor consent ordinary',
        'referent export-record ordinary',
      ])
    );
    expect(told.filter((w) => w === 'applied')).toHaveLength(11);
    expect(told).toEqual(
      expect.arrayContaining([
        'void:Authority',
        'void:Subject',
        'void:Payload',
        'closed:ana:10:0:0',
      ])
    );
  });
});

describe('the proof of work of a deposit', () => {
  const saved = process.env.VSS_WORK_SECRET;
  beforeAll(() => {
    process.env.VSS_WORK_SECRET = 'a-test-secret';
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.VSS_WORK_SECRET;
    else process.env.VSS_WORK_SECRET = saved;
  });

  it('is sealed under its own secret: JWT_SECRET neither stands in for it nor moves it', () => {
    const jwt = process.env.JWT_SECRET;
    const entry = 'a'.repeat(64);
    const before = mintChallenge(dispositif, entry, bitsFor(0), 1_000);
    try {
      process.env.JWT_SECRET = 'a-rotated-platform-secret';
      expect(mintChallenge(dispositif, entry, bitsFor(0), 1_000)).toEqual(before);
      const own = process.env.VSS_WORK_SECRET;
      delete process.env.VSS_WORK_SECRET;
      process.env.JWT_SECRET = own;
      expect(() => mintChallenge(dispositif, entry, bitsFor(0), 1_000)).toThrow('VSS_WORK_SECRET');
      process.env.VSS_WORK_SECRET = own;
    } finally {
      if (jwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = jwt;
    }
  });

  it('costs more as reports pour in, up to a bound', () => {
    expect([0, 29, 30, 60, 180, 5000].map(bitsFor)).toEqual([18, 18, 19, 20, 24, 24]);
  });

  it('cannot be bought before the flood', () => {
    const cheap = mintChallenge(dispositif, 'a'.repeat(64), bitsFor(0));
    expect(isPriceOf(cheap, 59)).toBe(true);
    expect(isPriceOf(cheap, 60)).toBe(false);
    expect(isPriceOf(Buffer.alloc(0), 0)).toBe(false);
  });

  it('is worth this entry alone, in time', () => {
    const [openHash, other] = ['a'.repeat(64), 'b'.repeat(64)];
    const challenge = mintChallenge(dispositif, openHash, 10, 0);
    let nonce = 0n;
    while (!isWork(challenge, nonce, 10)) nonce++;
    const hour = 60 * 60 * 1000;
    expect(isPaid(dispositif, openHash, challenge, nonce, hour)).toBe(true);
    expect(isPaid(dispositif, openHash, challenge, nonce, hour + 1)).toBe(false);
    expect(isPaid(dispositif, other, challenge, nonce, 0)).toBe(false);
    expect(isPaid('0'.repeat(32), openHash, challenge, nonce, 0)).toBe(false);
    // Neither the hour nor the price can be changed.
    for (const at of [7, 8]) {
      const forged = Buffer.from(challenge);
      forged[at] ^= 1;
      expect(isPaid(dispositif, openHash, forged, nonce, 0)).toBe(false);
    }
    expect(isPaid(dispositif, openHash, Buffer.alloc(3), nonce, 0)).toBe(false);
  });
});
