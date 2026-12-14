import { createHmac } from 'node:crypto';
import {
  guestSubject,
  mintGuestToken,
  readGuestToken,
  readGuestTokenContract,
} from './canaquiz-guest-token';

const SECRET = 'a-secret-for-the-spec';
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const HOUR = 3600_000;
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** A token with an arbitrary body, properly signed: isolates each claim check. */
function forge(body: Record<string, unknown>, header: Record<string, unknown> = { alg: 'HS256' }) {
  const head = b64(header);
  const payload = b64(body);
  const sig = createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url');
  return `${head}.${payload}.${sig}`;
}

describe('CanaQuiz guest token', () => {
  it('names the same type and subject prefix as the contract the gateway reads', () => {
    const contract = readGuestTokenContract();
    expect(contract).toMatchObject({ type: 'quiz_guest', subjectPrefix: 'qg:' });
    expect(guestSubject('p1')).toBe(`${contract.subjectPrefix}p1`);
    const token = mintGuestToken({ gameId: 'g1', playerId: 'p1' }, SECRET, NOW, HOUR);
    const body = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    expect(body).toMatchObject({ type: contract.type, sub: 'qg:p1', gid: 'g1' });
  });

  it('reads back what it minted, until the expiry on the injected clock', () => {
    const token = mintGuestToken({ gameId: 'g1', playerId: 'p1' }, SECRET, NOW, HOUR);
    expect(readGuestToken(token, SECRET, NOW + HOUR - 1000)).toEqual({
      gameId: 'g1',
      playerId: 'p1',
    });
    expect(readGuestToken(token, SECRET, NOW + HOUR)).toBeNull();
  });

  it('refuses a forged signature, another secret, a missing token and an empty secret', () => {
    const token = mintGuestToken({ gameId: 'g1', playerId: 'p1' }, SECRET, NOW, HOUR);
    const [h, p] = token.split('.');
    expect(readGuestToken(`${h}.${p}.AAAA`, SECRET, NOW)).toBeNull();
    expect(readGuestToken(token, 'another', NOW)).toBeNull();
    expect(readGuestToken(undefined, SECRET, NOW)).toBeNull();
    expect(readGuestToken(token, '', NOW)).toBeNull();
    expect(readGuestToken('not.a.jwt.at.all', SECRET, NOW)).toBeNull();
    expect(readGuestToken('###.###.###', SECRET, NOW)).toBeNull();
  });

  it('refuses a validly signed token of the wrong type, algorithm or subject', () => {
    const ok = {
      sub: 'qg:p1',
      type: 'quiz_guest',
      gid: 'g1',
      exp: Math.floor((NOW + HOUR) / 1000),
    };
    expect(readGuestToken(forge(ok), SECRET, NOW)).not.toBeNull();
    // An ACCESS token of a member is no guest pass.
    expect(readGuestToken(forge({ ...ok, type: 'access' }), SECRET, NOW)).toBeNull();
    expect(readGuestToken(forge({ ...ok, type: undefined }), SECRET, NOW)).toBeNull();
    expect(readGuestToken(forge(ok, { alg: 'none' }), SECRET, NOW)).toBeNull();
    expect(readGuestToken(forge({ ...ok, sub: 'user-1' }), SECRET, NOW)).toBeNull();
    expect(readGuestToken(forge({ ...ok, gid: undefined }), SECRET, NOW)).toBeNull();
    expect(readGuestToken(forge({ ...ok, exp: 'soon' }), SECRET, NOW)).toBeNull();
  });
});
