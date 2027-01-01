import { ENTRY_MAX_BYTES } from './dto/vss.dto';
import { SEAL_BYTES } from './vss-codec';
import { Shares, chainTakes, dossierTakes, notesTakes, takesPc, takesPhone } from './vss-room';

const MIB = 1024 * 1024;

describe('the room of a chain', () => {
  const little = { entries: 1, bytes: 0 };
  const greedy = { entries: 151, bytes: 0 };

  it('gives one referent a share, and nobody can be kept from leaving or the root from acting', () => {
    expect(chainTakes('ordinary', false, 500, { entries: 150, bytes: 0 })).toBe(true);
    expect(chainTakes('ordinary', false, 500, greedy)).toBe(false);
    expect(chainTakes('paired', false, 500, greedy)).toBe(false);
    expect(chainTakes('owed', false, 2000, greedy)).toBe(true);
    expect(chainTakes('ordinary', true, 2000, greedy)).toBe(true);
  });

  it('bounds the bytes too, and the phones of one account', () => {
    expect(chainTakes('paired', false, 9, { entries: 9, bytes: MIB / 4 + 1 })).toBe(false);
    expect([20, 21].map(takesPhone)).toEqual([true, false]);
    // A PC has its own, smaller cap: it never spends a phone's room.
    expect([5, 6].map(takesPc)).toEqual([true, false]);
  });

  it('keeps its end for two-person acts, then for the root', () => {
    expect(chainTakes('ordinary', false, 1200, little)).toBe(true);
    expect(chainTakes('ordinary', false, 1201, little)).toBe(false);
    expect(chainTakes('paired', false, 1600, little)).toBe(true);
    expect(chainTakes('paired', false, 1601, little)).toBe(false);
    expect(chainTakes('ordinary', true, 2001, little)).toBe(false);
  });
});

describe('the room of a dossier', () => {
  const used = (entries: number, bytes = 0) => ({ entries, bytes });
  const room = { log: used(9), mine: used(1), team: used(1) };
  const said = { ...room, need: 'ordinary' as const, byDepositor: false };
  const FULL = used(1401, 4 * MIB + 1);

  it('lets no writer fill it alone, in number or in size', () => {
    expect(dossierTakes({ ...said, mine: used(700, 2 * MIB) })).toBe(true);
    for (const mine of [used(701), used(8, 2 * MIB + 1)]) {
      expect(dossierTakes({ ...said, mine })).toBe(false);
      expect(dossierTakes({ ...said, mine, byDepositor: true })).toBe(false);
    }
  });

  it('never silences the depositor because the referents said too much', () => {
    expect(dossierTakes({ ...said, team: FULL })).toBe(false);
    expect(dossierTakes({ ...said, team: FULL, byDepositor: true })).toBe(true);
  });

  it('still takes a handover and a repair when the talk is full', () => {
    expect(dossierTakes({ ...said, team: FULL, need: 'owed' })).toBe(true);
    expect(dossierTakes({ ...said, team: FULL, need: 'repair' })).toBe(true);
    expect(dossierTakes({ ...said, need: 'repair', mine: used(51) })).toBe(false);
    expect(dossierTakes({ ...said, need: 'idle' })).toBe(false);
  });

  it('keeps its end for the depositor', () => {
    for (const log of [used(1801), used(5, 44 * MIB + 1)]) {
      expect(dossierTakes({ ...said, need: 'owed', log })).toBe(false);
      expect(dossierTakes({ ...said, need: 'owed', log, byDepositor: true })).toBe(true);
    }
    expect(dossierTakes({ ...said, need: 'owed', log: used(2001), byDepositor: true })).toBe(false);
    // Their own words do not spend it either.
    expect(dossierTakes({ ...said, log: used(1950), byDepositor: true })).toBe(true);
    expect(dossierTakes({ ...said, log: used(1951), byDepositor: true })).toBe(false);
  });
});

describe('the room post-quantum seals need', () => {
  const none = { entries: 0, bytes: 0 };
  const full = { entries: 5000, bytes: 500 * MIB };
  const room = { mine: full, team: full, byDepositor: false };

  it('never refuses a new key over a reader who left, however full the log is', () => {
    expect(dossierTakes({ ...room, need: 'forced', log: full })).toBe(true);
    expect(notesTakes({ ...room, need: 'forced', log: full })).toBe(true);
    expect(dossierTakes({ ...room, need: 'owed', log: full })).toBe(false);
  });

  it('holds the reference life of a dossier: 40 reading devices and 300 generations', () => {
    const readers = 40 * (32 + SEAL_BYTES);
    const history = 300 * (4 + SEAL_BYTES);
    const rekeys = 300 * readers;
    const admissions = 40 * history;
    const rotations = 20 * (history + readers);
    const log = { entries: 360, bytes: rekeys + admissions + rotations };
    const handover = { need: 'owed' as const, mine: none, team: none, log };
    expect(dossierTakes({ ...handover, byDepositor: false })).toBe(true);
    // The largest single entry still fits what the server takes in one request.
    expect(history + readers).toBeLessThan(ENTRY_MAX_BYTES);
  });
});

describe('the shares', () => {
  it('are counted by writer, and together', () => {
    const shares = new Shares();
    shares.add('ana', 10);
    shares.add('bob', 5);
    shares.add('ana', 1);
    expect(shares.of('ana')).toEqual({ entries: 2, bytes: 11 });
    expect(shares.of('nobody')).toEqual({ entries: 0, bytes: 0 });
    expect(shares.total).toEqual({ entries: 3, bytes: 16 });
  });
});
