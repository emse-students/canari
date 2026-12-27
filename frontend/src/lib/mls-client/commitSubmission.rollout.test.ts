import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INLINE_WELCOME_ENABLED,
  INLINE_WELCOME_SERVER_FRAGMENT,
  inlineWelcomeGate,
} from './commitSubmission';

/**
 * THE INLINE WELCOME MAY NOT BE TURNED ON BEFORE THE SERVER THAT ACCEPTS IT HAS SHIPPED IN A STABLE.
 *
 * A server that predates the field answers an untyped 400 to a commit naming `welcome`, which the
 * client reads as a definitive refusal. Store builds reach users before the estate serves the same
 * release, so the server change must be in a SHIPPED stable first (two-stable rollout). "Shipped" is
 * read from the repository: a changelog fragment is folded into `CHANGELOG.md` by a stable's bump,
 * so while the server change's fragment (matched by its FILE NAME, {@link
 * INLINE_WELCOME_SERVER_FRAGMENT}) still sits in `changelog.d/` no stable carries it.
 *
 * "Folded into CHANGELOG.md" is an APPROXIMATION of "shipped": the fold happens at the bump, which
 * runs before the production deploy, so the guard can open slightly early. It is still strictly
 * later than the merge, which is the failure it prevents; the follow-up entry owns the real
 * condition (a stable out on both stores and the estate).
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
/** The anchor the folded entry keeps from the fragment's link, so CHANGELOG.md can be searched. */
const FOLDED_ANCHOR = '#the-foreground-add-rides-the-same-door-1126';

const fragmentPending = () =>
  readdirSync(join(root, 'changelog.d')).includes(INLINE_WELCOME_SERVER_FRAGMENT);
const foldedIntoChangelog = () =>
  readFileSync(join(root, 'CHANGELOG.md'), 'utf8').includes(FOLDED_ANCHOR);

describe('the inline Welcome switch', () => {
  it('starts as the shipped constant, which a test seam alone may move', () => {
    expect(inlineWelcomeGate.on).toBe(INLINE_WELCOME_ENABLED);
  });

  it('is on only when a stable already carries the server change', () => {
    if (!INLINE_WELCOME_ENABLED) return;
    expect(fragmentPending(), 'the server change is still an unreleased fragment').toBe(false);
    expect(foldedIntoChangelog(), 'the server change is not in CHANGELOG.md').toBe(true);
  });

  it('is pinned to a live fragment while it is off (the guard above has something to watch)', () => {
    if (INLINE_WELCOME_ENABLED) return;
    expect(fragmentPending() || foldedIntoChangelog()).toBe(true);
  });
});
