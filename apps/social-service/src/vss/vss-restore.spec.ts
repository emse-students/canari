/**
 * A HAND-BACK IS NO WAY ROUND THE SERVER'S POLICY (review of #5043): `restoreChain`, `restoreDossier`
 * and `restoreNotes` judge each entry as the ordinary append does - a genesis only as the scheme was
 * created, the room counted against the entry's author, the phones an account may have, `idle`.
 *
 * The logs are stood in for: what is checked is the policy the service applies to what a log says
 * an entry did, which the Rust vectors cannot forge (they are honest by construction).
 */
import { HttpException, Logger } from '@nestjs/common';
import { VssChain } from './vss-chain';
import { VssDossier } from './vss-dossier';
import type { DossierRoom, Volume } from './vss-room';
import { VssService } from './vss.service';

const ID = '07070707-0707-0707-0707-070707070707';
const DOSSIER = 'ab'.repeat(32);
const none: Volume = { entries: 0, bytes: 0 };
const many: Volume = { entries: 100_000, bytes: 0 };

/** A store holding one scheme and one dossier, every log empty; the inserts are recorded. */
function store() {
  const inserts: string[] = [];
  const m = {
    query: jest.fn(async (sql: string) => {
      if (sql.startsWith('INSERT') || sql.startsWith('DELETE') || sql.startsWith('UPDATE')) {
        inserts.push(sql);
        return [];
      }
      if (sql.includes('FROM vss_dispositifs')) {
        return [
          { id: ID, name: 'Test', rootUserId: 'root', createdBy: 'admin', demonstration: true },
        ];
      }
      if (sql.includes('FROM vss_dossiers')) {
        return [{ id: Buffer.from(DOSSIER, 'hex'), dispositifId: ID }];
      }
      if (sql.includes('vss_dossier_readers')) return [{ '?column?': 1 }];
      return [];
    }),
  };
  const db = { transaction: (run: (manager: typeof m) => unknown) => run(m), manager: m };
  const vss = new VssService(db as never, {} as never, { tell: async () => undefined } as never);
  return { vss, inserts };
}

/** A chain whose next entry does what `pushed` says, and that counts what `share` says. */
function chain(
  pushed: object,
  share: Volume = none,
  phones = 1,
  joined: string | null = null,
  pcs = 0
) {
  return {
    length: 1,
    joined,
    push: jest.fn(() => pushed),
    writtenBy: () => share,
    phonesOf: () => phones,
    pcsOf: () => pcs,
    devicesOf: () => ['cd'.repeat(32)],
  } as unknown as VssChain;
}

/** A log (main or notes) whose next entry leaves `room`. */
function log(room: Partial<DossierRoom>) {
  return {
    id: DOSSIER,
    length: 1,
    readers: [],
    depositor: null,
    push: jest.fn(() => ({
      action: { kind: 'message' },
      room: { need: 'ordinary', byDepositor: false, log: none, mine: none, team: none, ...room },
    })),
  } as unknown as VssDossier;
}

async function refusal(run: Promise<unknown>): Promise<string | undefined> {
  try {
    await run;
  } catch (e) {
    if (e instanceof HttpException) return (e.getResponse() as { code?: string }).code;
    throw e;
  }
  throw new Error('it was accepted');
}

const entry = Buffer.from('entry').toString('base64');

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('restoreChain', () => {
  const genesis = (root: string) => ({
    action: { kind: 'genesis', root, creator: 'admin', name: 'Test', demonstration: true },
    account: null,
    byRoot: true,
    need: 'owed',
  });

  it('refuses a genesis that is not the scheme as the administrator created it', async () => {
    const { vss, inserts } = store();
    jest.spyOn(VssChain, 'stored').mockReturnValue(chain(genesis('mallory')));
    expect(await refusal(vss.restoreChain('mallory', ID, [entry]))).toBe('not-as-created');
    expect(inserts).toEqual([]);
  });

  it('refuses past one writer share, counted against the AUTHOR, not the sender', async () => {
    const { vss, inserts } = store();
    const pushed = {
      action: { kind: 'add-referent' },
      account: 'ana',
      byRoot: false,
      need: 'ordinary',
    };
    const stood = chain(pushed, many);
    const writtenBy = jest.spyOn(stood, 'writtenBy');
    jest.spyOn(VssChain, 'stored').mockReturnValue(stood);
    expect(await refusal(vss.restoreChain('root', ID, [entry]))).toBe('full');
    expect(writtenBy).toHaveBeenCalledWith('ana');
    expect(inserts).toEqual([]);
  });

  it('refuses a phone past the phones an account may have', async () => {
    const { vss } = store();
    const pushed = {
      action: { kind: 'add-device' },
      account: 'ana',
      byRoot: false,
      need: 'ordinary',
    };
    jest.spyOn(VssChain, 'stored').mockReturnValue(chain(pushed, none, 21, 'ana'));
    expect(await refusal(vss.restoreChain('root', ID, [entry]))).toBe('phones');
  });

  it("refuses a sixth PC, the root's included", async () => {
    const { vss } = store();
    const pushed = {
      action: { kind: 'add-own-web-device' },
      account: 'root',
      byRoot: true,
      need: 'ordinary',
    };
    jest.spyOn(VssChain, 'stored').mockReturnValue(chain(pushed, none, 1, 'root', 6));
    expect(await refusal(vss.restoreChain('root', ID, [entry]))).toBe('pcs');
  });
});

describe('restoreDossier and restoreNotes', () => {
  beforeEach(() => {
    jest.spyOn(VssChain, 'stored').mockReturnValue(chain({}));
  });

  it('refuse an entry that changes nothing', async () => {
    const { vss, inserts } = store();
    jest.spyOn(VssDossier, 'stored').mockReturnValue(log({ need: 'idle' }));
    expect(await refusal(vss.restoreDossier('root', DOSSIER, [entry]))).toBe('idle');
    jest.spyOn(VssDossier, 'storedNotes').mockReturnValue(log({ need: 'idle' }));
    expect(await refusal(vss.restoreNotes('root', DOSSIER, [entry]))).toBe('idle');
    expect(inserts).toEqual([]);
  });

  it('refuse an entry the room does not take, so a flood cannot stop an exclusion', async () => {
    const { vss, inserts } = store();
    jest.spyOn(VssDossier, 'stored').mockReturnValue(log({ log: many }));
    expect(await refusal(vss.restoreDossier('root', DOSSIER, [entry]))).toBe('full');
    jest.spyOn(VssDossier, 'storedNotes').mockReturnValue(log({ log: many }));
    expect(await refusal(vss.restoreNotes('root', DOSSIER, [entry]))).toBe('full');
    expect(inserts).toEqual([]);
  });
});
