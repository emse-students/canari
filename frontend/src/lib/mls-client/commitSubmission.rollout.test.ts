import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  INLINE_WELCOME_ENABLED,
  INLINE_WELCOME_SERVER_MARKER,
  inlineWelcomeGate,
} from './commitSubmission';

/**
 * THE INLINE WELCOME MAY NOT BE TURNED ON BEFORE THE SERVER THAT ACCEPTS IT HAS SHIPPED IN A STABLE.
 *
 * A server that predates the field answers an untyped 400 to a commit naming `welcome`, which the
 * client reads as a definitive refusal. Store builds reach users before the estate serves the same
 * release, so the server change must be in a SHIPPED stable first (two-stable rollout). "Shipped" is
 * read from the repository: a changelog fragment is folded into `CHANGELOG.md` by a stable's bump,
 * so while the server change's fragment still sits in `changelog.d/` no stable carries it.
 */
const root = join(process.cwd(), '..');

describe('the inline Welcome switch', () => {
  it('starts as the shipped constant, which a test seam alone may move', () => {
    expect(inlineWelcomeGate.on).toBe(INLINE_WELCOME_ENABLED);
  });

  it('is on only when a stable already carries the server change', () => {
    if (!INLINE_WELCOME_ENABLED) return;
    const pending = readdirSync(join(root, 'changelog.d')).filter(
      (f) =>
        f !== 'README.md' &&
        readFileSync(join(root, 'changelog.d', f), 'utf8').includes(INLINE_WELCOME_SERVER_MARKER)
    );
    expect(pending, 'the server change is still an unreleased fragment').toEqual([]);
    expect(readFileSync(join(root, 'CHANGELOG.md'), 'utf8')).toContain(
      INLINE_WELCOME_SERVER_MARKER
    );
  });

  it('is pinned to a live fragment while it is off (the guard above has something to watch)', () => {
    if (INLINE_WELCOME_ENABLED) return;
    const carriers = readdirSync(join(root, 'changelog.d')).filter(
      (f) =>
        f !== 'README.md' &&
        readFileSync(join(root, 'changelog.d', f), 'utf8').includes(INLINE_WELCOME_SERVER_MARKER)
    );
    const shipped = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').includes(
      INLINE_WELCOME_SERVER_MARKER
    );
    expect(carriers.length > 0 || shipped).toBe(true);
  });
});
