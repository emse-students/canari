import { describe, expect, test } from 'bun:test';
import { findingsOf, parseStates, STAGES } from './layout.mjs';
import { PENDING, READ_LAYOUT } from './read-layout.mjs';

/** A stage that holds its layout at 360 px. */
const good = () => ({
  innerWidth: 360,
  scrollWidth: 360,
  tags: ['ak-stage-identification'],
  card: { x: 0, y: 180, w: 360, h: 500 },
  locale: { x: 16, y: 16, w: 30, h: 42 },
  intro: { align: 'center' },
  controls: [
    {
      tag: 'h1',
      text: 'Connexion',
      x: 24,
      y: 300,
      w: 312,
      h: 36,
      inCard: true,
      fieldLabel: false,
      clipped: false,
      align: 'center',
    },
    {
      tag: 'label',
      text: 'Mot de passe',
      x: 24,
      y: 400,
      w: 312,
      h: 19,
      inCard: true,
      fieldLabel: true,
      clipped: false,
      align: 'left',
    },
    {
      tag: 'input',
      text: '',
      x: -2000,
      y: -2000,
      w: 211,
      h: 46,
      inCard: true,
      fieldLabel: false,
      clipped: false,
      align: 'start',
    },
  ],
});

const broken = (change) => {
  const seen = good();
  change(seen);
  return findingsOf(seen, { centredIntro: true, flow: true }, 360);
};

describe('findingsOf', () => {
  test('says nothing of a layout that holds, an input parked off screen included', () => {
    expect(findingsOf(good(), { centredIntro: true, flow: true }, 360)).toEqual([]);
  });

  test.each([
    ['a sideways scroll', (s) => (s.scrollWidth = 457), /scrolls sideways/],
    [
      'a control past the screen',
      (s) => (s.controls[0].w = 400),
      /h1 "Connexion" leaves the screen/,
    ],
    [
      'a control past the card',
      (s) => (s.card = { x: 0, y: 0, w: 300, h: 500 }),
      /leaves the card/,
    ],
    ['a clipped button', (s) => (s.controls[0].clipped = true), /is clipped/],
    ['a centred field label', (s) => (s.controls[1].align = 'center'), /left edge \(center\)/],
    [
      'a floating language selector',
      (s) => (s.locale = { x: 110, y: 191, w: 30, h: 42 }),
      /110,191/,
    ],
    ['a left-aligned intro', (s) => (s.intro.align = 'left'), /not centred \(left\)/],
    ['a missing intro', (s) => (s.intro = null), /not centred \(absent\)/],
    ['a card the reader lost', (s) => (s.card = null), /the card was not found/],
    [
      'a language selector the reader lost',
      (s) => (s.locale = null),
      /language selector was not found/,
    ],
  ])('reports %s', (_name, change, message) => {
    expect(broken(change).join('\n')).toMatch(message);
  });

  test('reports the overflow of an emulated phone, whose layout viewport grew with the button', () => {
    // What Chrome reads with mobile emulation on 360 px and a 500 px button on a device-width page.
    const seen = good();
    seen.innerWidth = 500;
    seen.scrollWidth = 500;
    seen.card.w = 500;
    seen.controls[0].w = 500;
    const found = findingsOf(seen, STAGES['sign-in'], 360).join('\n');
    expect(found).toMatch(/scrolls sideways \(500 px on a 360 px screen\)/);
    expect(found).toMatch(/the card leaves the screen/);
    expect(found).toMatch(/h1 "Connexion" leaves the screen/);
  });

  test('asks no card or selector of a server-rendered page that has none of the latter', () => {
    const seen = good();
    seen.locale = null;
    seen.controls[0].text = 'Page introuvable';
    expect(findingsOf(seen, STAGES['not-found'], 360)).toEqual([]);
  });

  test('holds the 404 page to its French title', () => {
    const seen = good();
    seen.controls[0].text = 'Not Found';
    expect(findingsOf(seen, STAGES['not-found'], 360).join('\n')).toMatch(/Page introuvable/);
  });
});

describe('STAGES', () => {
  test('a stage is proven by what only it draws, never by another page', () => {
    const seen = good();
    expect(STAGES['sign-in'].drawn(seen)).toBe(true);
    expect(STAGES.password.drawn(seen)).toBe(false);
    expect(STAGES['access-denied'].drawn(seen)).toBe(false);
  });
});

describe('parseStates', () => {
  test('reads the state lines among the shell banner and logs, an absent cookie as none', () => {
    const log =
      '### authentik shell\n{"event":"x"}\nLAYOUT-STATE sign-in /if/flow/a/ -\r\nLAYOUT-STATE terms /o/authorize/?a=1&b=2 abc.def\nLAYOUT-STATES-OK\n';
    expect(parseStates(log)).toEqual([
      { name: 'sign-in', path: '/if/flow/a/', cookie: null },
      { name: 'terms', path: '/o/authorize/?a=1&b=2', cookie: 'abc.def' },
    ]);
  });
});

describe('the page scripts', () => {
  test.each([
    ['READ_LAYOUT', READ_LAYOUT],
    ['PENDING', PENDING],
  ])('%s parses: it reaches the browser as text, so no import checks it', (_name, script) => {
    expect(() => new Function(`return ${script}`)).not.toThrow();
  });
});
