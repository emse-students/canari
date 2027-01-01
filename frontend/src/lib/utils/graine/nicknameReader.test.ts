// @vitest-environment happy-dom
import { webCryptoEngine } from '$lib/crypto/graineV2.testEngine';
import { newGraineSeed, newGraineSessionId } from '$lib/crypto/graine';
import type { StoredGraineSession } from '$lib/db/types';
import type { NicknameRecordRowDto, NicknameRecordsAnswer } from '$lib/services/ChannelService';
import { toBase64 } from '$lib/utils/hex';
import { resetOpenedNicknames } from './openedNicknames';
import { ERASED_MINTER_MARKER, nicknameAskKey, readOpenedNicknames } from './nicknameReader';
import { claimStateAsk, pruneStateAsks, resetStateAsks } from './stateReadLedger';
import { sealStateRecord, type StateRecordBody } from './stateRecord';
import { stateChannelIdOf, type StateScope } from './stateScope';
import { notedStateCounter } from './stateSeedNotes';
import type { StateReaderDeps } from './stateReader';
import type { NicknameReaderDeps } from './nicknameReader';

/**
 * The device's reader of the sealed NICKNAME records (sealed nicknames, N3): a record opens as its
 * member's only, a reset flag the sealed text contradicts is refused, a missing seed is asked once
 * under a ledger key of its own, and nothing that fails to open ever names anyone.
 */

const WS = '0b9f6a53-1c2d-4e7f-8a90-123456789abc';
const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';

let sessions: Map<string, StoredGraineSession>;
let answer: NicknameRecordsAnswer;
let asks: string[];

const bodyOf = (nickname: string | null, rev = 1): StateRecordBody => ({
  content: { kind: 'nickname', nickname },
  origin: 'authored',
  basedOnPlainRev: rev,
});

/** Seals a nickname record as the writer does and stores its session as a reader would hold it. */
async function serve(
  memberId: string,
  body: StateRecordBody,
  opts: {
    counter?: number;
    minter?: string;
    rowMinter?: string;
    store?: boolean;
    isReset?: boolean;
    rowMember?: string;
  } = {}
): Promise<NicknameRecordRowDto> {
  const scope: StateScope = { kind: 'nickname', workspaceId: WS, memberId };
  const counter = opts.counter ?? 1;
  const minter = opts.minter ?? 'carol';
  const seed = newGraineSeed();
  const sessionId = newGraineSessionId();
  const { secret, publicKey } = await webCryptoEngine.newSessionKeyPair();
  const sealed = await sealStateRecord({
    scope,
    counter,
    body,
    seed,
    sessionId,
    minterUserId: minter,
    sessionSecret: secret,
    engine: webCryptoEngine,
  });
  if (opts.store !== false) {
    sessions.set(sessionId, {
      workspaceId: WS,
      channelId: stateChannelIdOf(scope),
      sessionId,
      senderId: minter,
      seedB64: toBase64(seed),
      firstIndex: counter,
      createdAt: 1,
      v2: {
        minterDeviceId: 'dev1',
        signingPublicKeyB64: toBase64(publicKey),
        endorsementB64: 'AA==',
      },
    });
  }
  return {
    memberId: opts.rowMember ?? memberId,
    counter,
    sessionId,
    minterUserId: opts.rowMinter ?? minter,
    basedOnPlainRev: body.basedOnPlainRev,
    isReset: opts.isReset ?? (body.content.kind === 'nickname' && body.content.nickname === null),
    nonce: sealed.nonce,
    ciphertext: sealed.ciphertext,
    signature: sealed.signature,
  };
}

function deps(): NicknameReaderDeps {
  return {
    userId: 'dave',
    storage: { getGraineSession: async (id: string) => sessions.get(id) ?? null },
    deviceKey: () => 'key',
    engine: () => webCryptoEngine,
    api: { getNicknameRecords: async () => answer },
    askForSeed: (stateChannelId, sessionId) => asks.push(`${stateChannelId}|${sessionId}`),
  } satisfies NicknameReaderDeps & Pick<StateReaderDeps, 'askForSeed'>;
}

beforeEach(() => {
  localStorage.clear();
  resetStateAsks();
  resetOpenedNicknames();
  sessions = new Map();
  asks = [];
  answer = { writerEnabled: true, records: [] };
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('readOpenedNicknames', () => {
  it('opens a member record, a reset included', async () => {
    answer.records = [await serve(M1, bodyOf('Capitaine', 3)), await serve(M2, bodyOf(null, 4))];
    const opened = await readOpenedNicknames(WS, deps());
    expect(opened?.get(M1)).toEqual({
      nickname: 'Capitaine',
      basedOnPlainRev: 3,
      minterUserId: 'carol',
      isReset: false,
    });
    expect(opened?.get(M2)).toEqual({
      nickname: null,
      basedOnPlainRev: 4,
      minterUserId: 'carol',
      isReset: true,
    });
  });

  it('opens a record as that member only: a row served under another member id does not open (SWAP)', async () => {
    const row = await serve(M1, bodyOf('Capitaine'), { rowMember: M2 });
    answer.records = [row];
    // The session is stored for M1's text, the row names M2: the reader's text for M2 finds no match.
    const opened = await readOpenedNicknames(WS, deps());
    expect(opened?.size).toBe(0);
  });

  it('refuses a record whose clear isReset contradicts the sealed text, and does not note it', async () => {
    const row = await serve(M1, bodyOf('Capitaine'), { isReset: true });
    answer.records = [row];
    const opened = await readOpenedNicknames(WS, deps());
    expect(opened?.has(M1)).toBe(false);
    expect(
      notedStateCounter(
        'dave',
        WS,
        stateChannelIdOf({ kind: 'nickname', workspaceId: WS, memberId: M1 })
      )
    ).toBe(0);
    const lie = await serve(M2, bodyOf(null), { isReset: false });
    answer.records = [lie];
    expect((await readOpenedNicknames(WS, deps()))?.has(M2)).toBe(false);
  });

  it('a record sealed as a nickname of another kind or community never opens as this one (WRONG PLACE)', async () => {
    const row = await serve(M1, bodyOf('Capitaine'));
    sessions.get(row.sessionId)!.workspaceId = '7e1d3f20-2b4c-4a6d-8e9f-00aa11bb22cc';
    answer.records = [row];
    expect((await readOpenedNicknames(WS, deps()))?.size).toBe(0);
  });

  it('refuses a row whose minter is not the endorsed one, but vouches by the endorsement alone for an erased minter', async () => {
    answer.records = [
      await serve(M1, bodyOf('Forged'), { rowMinter: 'mallory' }),
      await serve(M2, bodyOf('Kept'), { rowMinter: ERASED_MINTER_MARKER }),
    ];
    const opened = await readOpenedNicknames(WS, deps());
    expect(opened?.has(M1)).toBe(false);
    expect(opened?.get(M2)?.nickname).toBe('Kept');
    // The authority check judges the ENDORSED account, never the marker the row carries.
    // MUTATION: handing on row.minterUserId makes this the erasure marker.
    expect(opened?.get(M2)?.minterUserId).toBe('carol');
  });

  it('a targeted read asks for one member and leaves the ledger of the others alone', async () => {
    const asked: Array<string | undefined> = [];
    answer.records = [await serve(M1, bodyOf('Capitaine'))];
    const d = deps();
    d.api = {
      getNicknameRecords: async (_ws: string, memberId?: string) => {
        asked.push(memberId);
        return answer;
      },
    };
    claimStateAsk(nicknameAskKey(WS), 'other-session');
    const opened = await readOpenedNicknames(WS, d, M1);
    expect(asked).toEqual([M1]);
    expect(opened?.get(M1)?.nickname).toBe('Capitaine');
    // A full read of this answer would have pruned 'other-session' from the ask-once ledger.
    expect(claimStateAsk(nicknameAskKey(WS), 'other-session')).toBe(false);
  });

  it('asks a missing seed ONCE, under a ledger key the names read cannot free (MISSING RECORD)', async () => {
    answer.records = [await serve(M1, bodyOf('Capitaine'), { store: false })];
    expect((await readOpenedNicknames(WS, deps()))?.size).toBe(0);
    expect(asks).toHaveLength(1);
    await readOpenedNicknames(WS, deps());
    expect(asks).toHaveLength(1);
    // The names' reader prunes the community's own key by ITS sessions: the nickname ask stays claimed.
    pruneStateAsks(WS, new Set());
    await readOpenedNicknames(WS, deps());
    expect(asks).toHaveLength(1);
    expect(claimStateAsk(nicknameAskKey(WS), answer.records[0].sessionId)).toBe(false);
  });

  it('a row that is not a member or lacks its reset flag is ignored, and one bad row never stops the next', async () => {
    const good = await serve(M2, bodyOf('Fine'));
    answer.records = [
      { ...(await serve(M1, bodyOf('X'))), memberId: 'not-a-uuid' },
      { ...(await serve(M1, bodyOf('X'))), isReset: undefined as unknown as boolean },
      good,
    ];
    const opened = await readOpenedNicknames(WS, deps());
    expect([...(opened?.keys() ?? [])]).toEqual([M2]);
  });

  it('answers null and holds nothing when the read fails or the answer is malformed (the plaintext stays)', async () => {
    const failing = deps();
    failing.api = {
      getNicknameRecords: async () => {
        throw new Error('offline');
      },
    };
    expect(await readOpenedNicknames(WS, failing)).toBeNull();
    answer = { writerEnabled: true } as unknown as NicknameRecordsAnswer;
    expect(await readOpenedNicknames(WS, deps())).toBeNull();
  });

  it('keeps the higher counter when two rows name one member, whatever the order of the answer (DUPLICATE)', async () => {
    const low = await serve(M1, bodyOf('Low'), { counter: 1 });
    const high = await serve(M1, bodyOf('High'), { counter: 2 });
    answer.records = [high, low];
    expect((await readOpenedNicknames(WS, deps()))?.get(M1)?.nickname).toBe('High');
    answer.records = [low, high];
    expect((await readOpenedNicknames(WS, deps()))?.get(M1)?.nickname).toBe('High');
  });

  it('the writer being off serves no record: an empty map, never an error', async () => {
    answer = { writerEnabled: false, records: [] };
    expect((await readOpenedNicknames(WS, deps()))?.size).toBe(0);
  });
});
