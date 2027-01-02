/**
 * What makes a sign-in stage broken, as geometry. Pure: the input is what `read-layout.mjs` read in the
 * page, so every rule is tested without a browser (`layout.test.mjs`).
 */

/** The widths every stage is read at: a phone, a tablet (where the card sits beside wide margins), a desktop. */
export const WIDTHS = [360, 768, 1280];

/** Rounding allowance, in CSS pixels. */
const SLACK = 1;

/** Where the language selector is pinned (70-brand.yaml, `ak-locale-select`), in CSS pixels. */
const LOCALE_CORNER = 16;

/** An element pushed this far off screen is hidden on purpose (authentik's password-manager inputs). */
const OFF_SCREEN = -1000;

const has = (tag) => (seen) => seen.tags.includes(tag);
const title = (seen) => seen.controls.find((c) => c.tag === 'h1')?.text ?? '';

/**
 * Every stage the states program (`infrastructure/authentik/test-layout-states.py`) opens, with the
 * proof it is on screen. A proof names what only THAT stage draws, so a redirect elsewhere (a refused
 * cookie, a flow that moved) fails rather than reading another page's layout as this one's.
 */
export const STAGES = {
  'sign-in': { drawn: has('ak-stage-identification'), centredIntro: true },
  'not-found': { drawn: (s) => title(s) !== '', title: 'Page introuvable' },
  password: { drawn: has('ak-stage-password') },
  'second-factor': { drawn: has('ak-stage-authenticator-validate') },
  terms: { drawn: has('ak-stage-prompt') },
  'access-denied': { drawn: (s) => title(s) === 'Permission refusée' },
  'totp-setup': { drawn: has('ak-stage-authenticator-totp') },
  'first-sign-in': { drawn: has('ak-stage-prompt') },
};

/**
 * The `LAYOUT-STATE <name> <path> <cookie|->` lines of the states program's output, which `ak shell`
 * surrounds with its own banner and structured logs.
 * @param {string} log
 */
export function parseStates(log) {
  return [...log.matchAll(/^LAYOUT-STATE (\S+) (\S+) (\S+)\r?$/gm)].map((m) => ({
    name: m[1],
    path: m[2],
    cookie: m[3] === '-' ? null : m[3],
  }));
}

/**
 * What is wrong with one stage at one width, in words; an empty list is a layout that holds.
 * @param {object} seen what `READ_LAYOUT` returned
 * @param {{ title?: string, centredIntro?: boolean }} stage
 * @returns {string[]}
 */
export function findingsOf(seen, stage) {
  const findings = [];
  const within = (r, left, right) => r.x >= left - SLACK && r.x + r.w <= right + SLACK;
  const name = (c) => `${c.tag} "${c.text}"`;
  const shown = seen.controls.filter((c) => c.x > OFF_SCREEN);

  if (seen.scrollWidth > seen.viewport + SLACK)
    findings.push(
      `the page scrolls sideways (${seen.scrollWidth} px on a ${seen.viewport} px screen)`
    );
  for (const c of shown)
    if (!within(c, 0, seen.viewport))
      findings.push(`${name(c)} leaves the screen (${c.x}..${c.x + c.w})`);
  if (seen.card) {
    if (!within(seen.card, 0, seen.viewport)) findings.push('the card leaves the screen');
    // The language selector sits in the page corner and the footer under the card, both outside it.
    for (const c of shown.filter((x) => x.inCard))
      if (!within(c, seen.card.x, seen.card.x + seen.card.w))
        findings.push(`${name(c)} leaves the card (${c.x}..${c.x + c.w})`);
  }
  for (const c of shown) if (c.clipped) findings.push(`${name(c)} is clipped`);
  for (const c of shown)
    if (c.fieldLabel && c.align !== 'left' && c.align !== 'start')
      findings.push(`${name(c)} is not on its field's left edge (${c.align})`);
  if (seen.locale && (seen.locale.x !== LOCALE_CORNER || seen.locale.y !== LOCALE_CORNER))
    findings.push(
      `the language selector is at ${seen.locale.x},${seen.locale.y}, not in the corner`
    );
  if (stage.centredIntro && seen.intro?.align !== 'center')
    findings.push(
      `the sentence under the title is not centred (${seen.intro ? seen.intro.align : 'absent'})`
    );
  if (stage.title && title(seen) !== stage.title)
    findings.push(`the title reads "${title(seen)}", not "${stage.title}"`);
  return findings;
}
