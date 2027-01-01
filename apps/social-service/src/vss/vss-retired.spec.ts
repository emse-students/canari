/**
 * A scheme of the classical format is GONE on every route that would replay it: 410 `retired-scheme` is
 * the answer a phone forgets it on. A refusal of the format, or an absence, would never make it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException, Logger } from '@nestjs/common';
import { VssService } from './vss.service';

const ID = '07070707-0707-0707-0707-070707070707';
const DOSSIER = 'ab'.repeat(32);
const TOKEN = 'cd'.repeat(32);
const classical = Buffer.from(
  readFileSync(
    join(__dirname, '../../../../frontend/mls-core/tests/fixtures/vss-classical-genesis.hex'),
    'utf8'
  ).trim(),
  'hex'
);

function service() {
  const m = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM vss_dispositifs')) return [{ id: ID, name: 'Old' }];
      if (sql.includes('FROM vss_chain_entries')) return [{ entry: classical }];
      if (sql.includes('FROM vss_dossiers')) {
        const tokenHash = createHash('sha256').update(Buffer.from(TOKEN, 'hex')).digest();
        return [{ id: Buffer.from(DOSSIER, 'hex'), dispositifId: ID, tokenHash }];
      }
      return [];
    }),
  };
  const db = { transaction: (run: (manager: typeof m) => unknown) => run(m), manager: m };
  return new VssService(db as never, {} as never, { tell: async () => undefined } as never);
}

async function answer(run: Promise<unknown>) {
  try {
    await run;
  } catch (e) {
    if (e instanceof HttpException) {
      return [e.getStatus(), (e.getResponse() as { code?: string }).code];
    }
    throw e;
  }
  return 'served';
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('a retired scheme', () => {
  const gone = [410, 'retired-scheme'];
  const code = { locator: 'ef'.repeat(16), token: TOKEN };

  it('is gone for a depositor', async () => {
    const vss = service();
    expect(await answer(vss.open(ID))).toEqual(gone);
    expect(await answer(vss.depositorRead({ ...code }))).toEqual(gone);
  });

  it('is gone for a referent, whatever they ask of it', async () => {
    const vss = service();
    expect(await answer(vss.appendChain('root', ID, { entry: 'AAAA' }))).toEqual(gone);
    expect(await answer(vss.listDossiers('root', ID))).toEqual(gone);
    expect(await answer(vss.referentRead('root', DOSSIER))).toEqual(gone);
    expect(await answer(vss.listDestroyed('root', ID, 'aa'.repeat(32)))).toEqual(gone);
  });
});
