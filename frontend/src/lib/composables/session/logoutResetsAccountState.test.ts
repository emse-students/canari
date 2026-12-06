import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Source guard on what sign-out forgets of the account leaving the tab. `endSessionImpl` runs over the
 * same dozen module-level dependencies `offlineUnlock.test.ts` describes, so the call is pinned in
 * the source rather than through a harness that would assert its own mocks.
 *
 * `resetAnnouncementState` had no caller (found 2026-10-12): the store's once-per-opening latch
 * stayed set, so a second account signing in in the same tab was never asked for its own
 * announcement and could be shown the first account's. Its behaviour is tested in
 * `stores/announcement.test.ts`; this pins that sign-out runs it.
 */
// THROUGH A PARAMETER, NOT A LITERAL: Vite rewrites `new URL('<literal>', import.meta.url)` into a
// served `http:` asset URL, which `fileURLToPath` refuses.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const sessionAuth = read('./sessionAuth.ts');

describe('sign-out forgets the account that left', () => {
  it('resets the announcement state', () => {
    const logout = sessionAuth.slice(sessionAuth.indexOf('export function endSessionImpl'));
    expect(logout).toContain('resetAnnouncementState();');
  });

  it('resets the seen first-time helps, so the next account is read on its own behalf', () => {
    const logout = sessionAuth.slice(sessionAuth.indexOf('export function endSessionImpl'));
    expect(logout).toContain('resetSeenHelps();');
  });

  it('resets the guide engine, so a suspended tour of the leaving account never resumes for the next', () => {
    const logout = sessionAuth.slice(sessionAuth.indexOf('export function endSessionImpl'));
    expect(logout).toContain('guideEngine.reset();');
  });

  it('drops the frames left unacknowledged, so the next account never re-fetches for the leaving one', () => {
    // A SIGN-OUT ONLY: a lost session keeps them, its next client being the same account's.
    const logout = sessionAuth.slice(
      sessionAuth.indexOf('export function endSessionImpl'),
      sessionAuth.indexOf('export function endLostSessionImpl')
    );
    const lost = sessionAuth.slice(sessionAuth.indexOf('export function endLostSessionImpl'));
    expect(logout).toContain('resetUnackedFrames();');
    expect(lost.slice(0, lost.indexOf('\n}\n'))).not.toContain('resetUnackedFrames();');
  });
});
