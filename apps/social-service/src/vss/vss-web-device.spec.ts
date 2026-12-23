/**
 * A PC IS A DEVICE THAT READS AND WORKS AND NEVER GOVERNS (docs/wiki/protocols/vss-referent-pc.md, slice 0).
 *
 * The server judges as the apps do: the vectors Rust wrote (`vss-web-device-vectors.txt`, read by
 * `vss::web_tests` too) give every entry its verdict here, and the admission of a PC - wire type 12 - tells
 * every account in post, once, by the neutral push, and a phone's admission tells nobody.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, Logger } from '@nestjs/common';
import { PLATFORM_WEB, VssChain } from './vss-chain';
import { VssRefusal } from './vss-codec';
import { VssService } from './vss.service';

const rows = readFileSync(
  join(__dirname, '../../../../frontend/mls-core/tests/fixtures/vss-web-device-vectors.txt'),
  'utf8'
)
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split(' '));
const dispositif = rows[0][1];
const chainRows = rows.filter(([kind]) => kind === 'chain');
const entries = chainRows.map(([, , hex]) => Buffer.from(hex, 'hex'));
const ID = '07070707-0707-0707-0707-070707070707';

function verdict(push: () => unknown): string {
  try {
    push();
    return 'applied';
  } catch (e) {
    if (!(e instanceof VssRefusal)) throw e;
    return e.code.startsWith('void:') ? e.code : `error:${e.code}`;
  }
}

describe('the web device vectors shared with mls-core', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('gives every entry its verdict: a PC is admitted by type 12 alone and signs nothing', () => {
    const chain = new VssChain(dispositif);
    const got = entries.map((entry) => verdict(() => chain.push(entry)));
    expect(got).toEqual(chainRows.map(([, v]) => v));
    expect(got.filter((v) => v.startsWith('void:'))).toHaveLength(18);
    // Three PCs were admitted, and the colleague a phone removed at the end is gone with hers.
    expect(chain.accountsInPost()).toEqual(['bob', 'root']);
  });

  it('ties the platform byte of a PC to the one the core writes', () => {
    expect(PLATFORM_WEB).toBe(Number(rows.find(([kind]) => kind === 'const')?.[2]));
  });

  it('voids a genesis carrying a web card, and a web card proposed then approved', () => {
    const genesis = rows.find(([kind]) => kind === 'genesis');
    expect(genesis).toBeDefined();
    expect(verdict(() => new VssChain(dispositif).push(Buffer.from(genesis![2], 'hex')))).toBe(
      genesis![1]
    );
    // The proposal of the card stands (a phone proposes it) and its approval is void:Device, in the chain.
    expect(chainRows.slice(-3).map(([, v]) => v)).toEqual(['applied', 'void:Device', 'applied']);
  });

  it('counts phones and PCs apart, whatever their departures', () => {
    const chain = new VssChain(dispositif);
    entries.forEach((entry) => verdict(() => chain.push(entry)));
    const [, , phones, pcs] = rows.find(([kind]) => kind === 'active')!;
    expect([chain.phonesOf('root'), chain.pcsOf('root')]).toEqual([Number(phones), Number(pcs)]);
  });
});

describe('the news of a PC (appendChain)', () => {
  let tell: jest.Mock;
  let held: Buffer[];

  function service() {
    const m = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM vss_dispositifs')) {
          return [
            { id: ID, name: 'Test', rootUserId: 'root', createdBy: 'admin', demonstration: true },
          ];
        }
        if (sql.includes('FROM vss_chain_entries')) return held.map((entry) => ({ entry }));
        return [];
      }),
    };
    const db = { transaction: (run: (manager: typeof m) => unknown) => run(m), manager: m };
    const vss = new VssService(db as never, {} as never, { tell } as never);
    jest.spyOn(vss as never, 'releaseDeparted').mockResolvedValue(undefined as never);
    return vss;
  }
  const send = (vss: VssService, account: string, at: number) =>
    vss.appendChain(account, ID, { entry: entries[at].toString('base64') } as never);

  beforeEach(() => {
    tell = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("tells every account in post, once, when a referent's PC is admitted", async () => {
    held = entries.slice(0, 5);
    await send(service(), 'root', 5);
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tell).toHaveBeenCalledWith(['ana', 'bob', 'root']);
  });

  it('tells nobody of any other act, a phone included', async () => {
    held = entries.slice(0, 3);
    await send(service(), 'root', 3);
    expect(tell).not.toHaveBeenCalled();
  });

  it('tells nobody of an entry already kept', async () => {
    held = entries.slice(0, 6);
    await send(service(), 'root', 5);
    expect(tell).not.toHaveBeenCalled();
  });

  it('tells nobody of a void entry, which is refused', async () => {
    held = entries.slice(0, 9);
    await expect(send(service(), 'root', 9)).rejects.toBeInstanceOf(HttpException);
    expect(tell).not.toHaveBeenCalled();
  });
});
