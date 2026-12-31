/**
 * The phone's pairing: it signs ONLY into a live claim, repeats nothing it must not, and stops on an answer.
 * Every collaborator is a mock; the rules (what signs, what is sealed, what is retried) are the subject.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VssError } from '../engine';

const m = vi.hoisted(() => ({
  claim: vi.fn(),
  post: vi.fn(),
  pcOffer: vi.fn(),
  pcAnchor: vi.fn(),
  syncTeam: vi.fn(),
  writeTeamAct: vi.fn(),
  append: vi.fn(),
  restore: vi.fn(),
  readScheme: vi.fn(),
}));
vi.mock('./pairingMailbox', () => ({
  claimPairing: m.claim,
  postPairing: m.post,
  isMailboxAnswer: (e: unknown) => (e as { answer?: boolean })?.answer === true,
}));
vi.mock('./native', () => ({
  pcOffer: m.pcOffer,
  pcAnchor: m.pcAnchor,
  syncTeam: m.syncTeam,
  writeTeamAct: m.writeTeamAct,
}));
vi.mock('./api', () => ({ appendTeamEntry: m.append, restoreTeamEntries: m.restore }));
vi.mock('../anonymousApi', () => ({ readScheme: m.readScheme }));

const { addScannedPc, POST_ATTEMPTS } = await import('./phonePairing');

const HEX = '07'.repeat(16);
const PC = 'aa'.repeat(32);
const team = (withPc: boolean, giveBack: string[] = []) => ({
  view: {
    length: withPc ? 2 : 1,
    head: 'bb'.repeat(32),
    referents: [{ devices: withPc ? [{ id: PC }] : [{ id: 'cc'.repeat(32) }] }],
  },
  giveBack,
});

beforeEach(() => {
  Object.values(m).forEach((f) => f.mockReset());
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  m.pcOffer.mockResolvedValue({ dispositif: HEX, address: 'ad', card: 'Y2FyZA==', pc: PC });
  m.claim.mockResolvedValue('joined');
  m.readScheme.mockResolvedValue({ chain: ['e1'] });
  m.writeTeamAct.mockResolvedValue('entry');
  m.append.mockResolvedValue({ length: 2 });
  m.pcAnchor.mockResolvedValue(btoa('sealed'));
  m.post.mockResolvedValue(undefined);
  m.syncTeam.mockResolvedValueOnce(team(false)).mockResolvedValueOnce(team(true));
});

describe('the phone adds a PC', () => {
  it('claims, signs the type 12 act, appends, syncs, seals the new head and posts it', async () => {
    await addScannedPc('qr', [HEX]);
    expect(m.claim).toHaveBeenCalledWith('ad');
    expect(m.writeTeamAct).toHaveBeenCalledWith(HEX, {
      kind: 'add-own-web-device',
      card: 'Y2FyZA==',
    });
    expect(m.pcAnchor).toHaveBeenCalledWith({ length: 2, hash: 'bb'.repeat(32) });
    expect(m.post).toHaveBeenCalledTimes(1);
    // claim BEFORE any signature
    expect(m.claim.mock.invocationCallOrder[0]).toBeLessThan(
      m.writeTeamAct.mock.invocationCallOrder[0]
    );
  });

  it.each(['claimed', 'replaced-expired', 'taken'])(
    'signs nothing when the claim answers %s (no PC is waiting)',
    async (answer) => {
      m.claim.mockResolvedValue(answer);
      await expect(addScannedPc('qr', [HEX])).rejects.toMatchObject({ code: 'refused' });
      expect(m.writeTeamAct).not.toHaveBeenCalled();
      expect(m.append).not.toHaveBeenCalled();
      expect(m.post).not.toHaveBeenCalled();
    }
  );

  it('does not sign again a PC the chain already admits: it only seals and posts', async () => {
    m.syncTeam.mockReset().mockResolvedValueOnce(team(true));
    await addScannedPc('qr', [HEX]);
    expect(m.writeTeamAct).not.toHaveBeenCalled();
    expect(m.append).not.toHaveBeenCalled();
    expect(m.pcAnchor).toHaveBeenCalledTimes(1);
    expect(m.post).toHaveBeenCalledTimes(1);
  });

  it('seals nothing when the chain does not admit the PC after the append', async () => {
    m.syncTeam.mockReset().mockResolvedValue(team(false));
    await expect(addScannedPc('qr', [HEX])).rejects.toBeInstanceOf(VssError);
    expect(m.pcAnchor).not.toHaveBeenCalled();
  });

  it('hands back the entries the server lost before it signs', async () => {
    m.syncTeam
      .mockReset()
      .mockResolvedValueOnce(team(false, ['lost']))
      .mockResolvedValueOnce(team(true));
    await addScannedPc('qr', [HEX]);
    expect(m.restore).toHaveBeenCalledWith(expect.any(String), ['lost']);
    expect(m.restore.mock.invocationCallOrder[0]).toBeLessThan(
      m.writeTeamAct.mock.invocationCallOrder[0]
    );
  });

  it('resends the SAME sealed bytes on a transport failure, never re-sealing', async () => {
    m.post
      .mockRejectedValueOnce(new TypeError('network'))
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(undefined);
    await addScannedPc('qr', [HEX]);
    expect(m.pcAnchor).toHaveBeenCalledTimes(1);
    expect(m.post).toHaveBeenCalledTimes(3);
    const sent = m.post.mock.calls.map((c) => [...c[1]].join());
    expect(new Set(sent).size).toBe(1);
  });

  it('gives up after the attempts, and stops at once on a mailbox answer', async () => {
    m.post.mockRejectedValue(new TypeError('network'));
    await expect(addScannedPc('qr', [HEX])).rejects.toBeInstanceOf(TypeError);
    expect(m.post).toHaveBeenCalledTimes(POST_ATTEMPTS);
    m.post.mockReset().mockRejectedValue(Object.assign(new Error('not-claimed'), { answer: true }));
    m.syncTeam.mockReset().mockResolvedValueOnce(team(true));
    await expect(addScannedPc('qr', [HEX])).rejects.toThrow('not-claimed');
    expect(m.post).toHaveBeenCalledTimes(1);
  });
});
