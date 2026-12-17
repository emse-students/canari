import { Log } from '$lib/utils/Log';
import {
  DEFAULT_CHARACTER,
  UNIFORM_NAVY_COLOUR,
  validateCharacter,
  type CanaquizCharacter,
  type CharacterField,
  type CharacterMood,
} from './character';

/**
 * THE CANAQUIZ CHARACTERS, drawn in Le Pic's flat-polygon style (a lit half and a shaded half;
 * owner, 2026-12-10; docs/wiki/frontend/modules/canaquiz.md, "Characters"). The geometry is the validated
 * mock-up's, ported as it is: a rounded, taller skull (dome from y=35) with every hat lifted by 9.
 * Every colour is a fixed `--color-cq-*` token of `app.css`, never a hex. The catalogue SIZES are
 * `libs/contracts/canaquiz-character.json`; the tables here must have exactly that many entries (the
 * test asserts it), and the names of the options are Paraglide messages (`character.ts`).
 */

/** The lit and shaded half of each skin, as token names. */
const SKINS: readonly (readonly [string, string])[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [
  'var(--color-cq-skin-' + i + ')',
  'var(--color-cq-skin-' + i + '-shade)',
]);
/** The hair colours (and the eyebrows' ink). */
const HAIR_COLORS: readonly string[] = [0, 1, 2, 3, 4, 5, 6, 7].map(
  (i) => 'var(--color-cq-hair-' + i + ')'
);
/** The outfit colours (the hoodie and the pompom beanie take one). */
const OUTFIT_COLORS: readonly string[] = [0, 1, 2, 3, 4, 5].map(
  (i) => 'var(--color-cq-outfit-' + i + ')'
);

/** What a face draws for a mood: brows, eyes, mouth, and how much the cheeks blush. */
interface Face {
  br: string;
  ey: string;
  mo: string;
  bl: number;
}

const FACES: Record<CharacterMood, Face> = {
  happy: {
    br: 'M78 75 L92 73 M108 73 L122 75',
    ey: 'M81 90 Q85 85 89 90 M111 90 Q115 85 119 90',
    mo: 'M92 108.5 Q100 115 108 108.5',
    bl: 0.6,
  },
  joy: {
    br: 'M78 72 L92 70 M108 70 L122 72',
    ey: 'M81 90 Q85 84 89 90 M111 90 Q115 84 119 90',
    mo: 'M90 107 Q100 120 110 107 Z',
    bl: 0.8,
  },
  worried: {
    br: 'M78 77 L92 74 M108 74 L122 77',
    ey: 'M85 87 L85 90.5 M115 87 L115 90.5',
    mo: 'M93 112 Q100 107 107 112',
    bl: 0.35,
  },
  think: {
    br: 'M78 74 L92 77 M108 75 L122 72',
    ey: 'M86 87 L86 90 M116 86 L116 89',
    mo: 'M95 111 L106 109',
    bl: 0.35,
  },
};
const P = (pts: string, f: string): string => `<polygon points="${pts}" fill="${f}"/>`;
type Pt = readonly [number, number];
const polyline = (a: readonly Pt[]): string => a.map(([x, y]) => `${x},${y}`).join(' ');
/** The right half of a lit-from-the-left drawing: a 12% black wash, the shaded half of Le Pic's style. */
const SHADE = 'var(--color-cq-shade-12)';
/** The left half of a dark drawing, where a black wash would not show: a 12% white wash. */
const LIT = 'var(--color-cq-lit-12)';

/* ================================ HAIR ================================
 * A hair is three things: what sits BEHIND the head (the volume), the FRONT (a dome whose lower
 * edge is the hairline) and, for a few, a crest that only exists with a bare top. A hat changes the
 * front: a hat that covers the skull squashes the hair, so the front becomes a BAND that starts at
 * the hat's lower edge and ends at the hairline (hair never vanishes under a hat, and there is
 * never skin between the hat and the hair); a hat that only sits on top (crown, flowers) leaves
 * the dome as it is and is lifted by the volume of the hair instead. */

/** The lower edge of each hair's front, left to right (null: no front at all). */
const HAIRLINES: readonly (readonly Pt[] | null)[] = [
  null,
  // 1 fringe: a short, toothed fringe
  [
    [62, 72],
    [68, 72],
    [72, 77],
    [81, 73.5],
    [91, 78],
    [101, 73.5],
    [111, 78],
    [120, 73.5],
    [129, 77],
    [132, 72],
    [138, 72],
  ],
  // 2 mohawk: the shaved sides, a stubble shadow only
  [
    [62, 66],
    [80, 58],
    [100, 54],
    [120, 58],
    [138, 66],
  ],
  // 3 afro: a high round hairline, a big forehead
  [
    [62, 70],
    [66, 63],
    [80, 57],
    [100, 54],
    [120, 57],
    [134, 63],
    [138, 70],
  ],
  // 4 pigtails: straight bangs
  [
    [62, 74],
    [68, 74],
    [100, 70],
    [132, 74],
    [138, 74],
  ],
  // 5 long: a middle parting, the hair falls on both sides
  [
    [62, 80],
    [66, 80],
    [100, 68],
    [134, 80],
    [138, 80],
  ],
  // 6 tuft: the same toothed fringe as 1
  [
    [62, 72],
    [68, 72],
    [72, 77],
    [81, 73.5],
    [91, 78],
    [101, 73.5],
    [111, 78],
    [120, 73.5],
    [129, 77],
    [132, 72],
    [138, 72],
  ],
];
/** Opacity of a hair's front: the mohawk's shaved sides are only a shadow of stubble. */
const FRONT_OPACITY: readonly number[] = [1, 1, 0.3, 1, 1, 1, 1];
/** Hairs that have temple pieces in front of the ears. */
const HAS_SIDES: readonly boolean[] = [false, true, false, false, true, false, true];
/** How much a hat that only SITS on the hair (crown, flowers) is lifted by the hair's volume. */
const HAIR_LIFT: readonly number[] = [0, 0, 0, 22, 0, 0, 0];

const SIDES = (c: string): string =>
  P('64,68 80,68 75,74 69,80 64,84 63,76', c) + P('136,68 120,68 125,74 131,80 136,84 137,76', c);

/**
 * Gives a hair a readable edge on any background (white hair on a light card, black on a dark one):
 * the same shapes first, in the edge tone and stroked, then the hair itself over them.
 */
const edged = (svg: string, c: string): string =>
  svg === ''
    ? ''
    : svg.replaceAll(
        `fill="${c}"`,
        'fill="var(--color-cq-hair-edge)" stroke="var(--color-cq-hair-edge)" stroke-width="2.6" stroke-linejoin="round"'
      ) + svg;

/** What sits behind the head. `covered`: a hat squashes the volume into a bowl around the face. */
function hairBack(h: number, c: string, covered: boolean): string {
  if (h === 3)
    return (
      (covered
        ? `<ellipse cx="100" cy="94" rx="52" ry="34" fill="${c}"/>`
        : `<circle cx="100" cy="66" r="54" fill="${c}"/>`) +
      `<circle cx="64" cy="96" r="18" fill="${c}"/><circle cx="136" cy="96" r="18" fill="${c}"/>`
    );
  if (h === 5) return P('60,66 140,66 150,150 120,140 100,72 80,140 50,150', c);
  if (h === 4)
    return `<circle cx="52" cy="78" r="16" fill="${c}"/><circle cx="148" cy="78" r="16" fill="${c}"/>`;
  return '';
}

/**
 * The front of a hair. `cover` is the hat's lower edge when a hat covers the skull (the front
 * becomes a band under it); null leaves the dome (a bare head, or a hat that only sits on top).
 */
function hairFront(
  h: number,
  c: string,
  cover: ((x: number) => number) | null,
  bare: boolean,
  crest: boolean
): string {
  const line = HAIRLINES[h];
  if (!line) return '';
  const op = FRONT_OPACITY[h] === 1 ? '' : ` fill-opacity="${FRONT_OPACITY[h]}"`;
  const first = line[0];
  const last = line[line.length - 1];
  let shape: string;
  if (cover) {
    // Between the hat's lower edge and the hairline; where the hat reaches below the hairline
    // there is no hair to show, so the band closes on itself.
    const top = line.map(([x, y]): Pt => [x, Math.min(cover(x), y)]);
    shape = `<polygon points="${polyline(top)} ${polyline([...line].reverse())}" fill="${c}"${op}/>`;
  } else {
    shape =
      `<path d="M${first[0]} ${first[1]} L62 64 Q62 34 100 32 Q138 34 138 64 L${last[0]} ${last[1]} ` +
      [...line]
        .reverse()
        .map(([x, y]) => `L${x} ${y}`)
        .join(' ') +
      ` Z" fill="${c}"${op}/>`;
  }
  let out = shape + (HAS_SIDES[h] ? SIDES(c) : '');
  // Only a bare head shows the tuft, and a mohawk's crest comes through a crown or a wreath only:
  // under any other hat they lie flat.
  if (crest && h === 2) out += P('89,56 89,40 86,-2 96,10 100,-12 104,10 114,-2 111,40 111,56', c);
  if (bare && h === 6) out += P('98,36 114,12 128,20 112,26 118,36', c);
  return out;
}

/* ================================ HATS ================================ */

export interface HatDef {
  /** `cover`: squashes the hair into a band under it; `perch`: sits on top of the hair, lifted by its volume. */
  mode: 'cover' | 'perch';
  /** Where the hat's lower edge lies (y) at a given x, for a covering hat. */
  edge: (x: number) => number;
  /** The hat is drawn in the outfit colour. */
  takesColour: boolean;
  /** The hat's highest point (y, before the lift), so a lift never pushes it out of the frame. */
  top?: number;
  /** A mohawk's crest comes through the hat (a crown, a wreath) instead of lying flat under it. */
  crest?: boolean;
  /** The hat's own drawing, in the validated mock-up's coordinates (the caller lifts it by 9). */
  art: (c: string) => string;
}
const flat = (y: number) => (): number => y;

const HATS: readonly (HatDef | null)[] = [
  null,
  // 1 kepi
  {
    mode: 'cover',
    edge: flat(62),
    takesColour: false,
    art: () =>
      P('68,14 132,14 136,56 64,56', 'var(--color-cq-navy)') +
      P('100,14 132,14 136,56 100,56', 'var(--color-cq-navy-lit)') +
      P('64,52 136,52 136,62 64,62', 'var(--color-cq-gold)') +
      P('60,62 140,62 136,71 64,71', 'var(--color-cq-ink)') +
      P('68,14 132,14 133,24 67,24', 'var(--color-cq-cap-band)'),
  },
  // 2 top hat
  {
    mode: 'cover',
    edge: flat(57),
    takesColour: false,
    art: () =>
      P('66,-6 134,-6 137,56 63,56', 'var(--color-cq-top-hat)') +
      P('100,-6 134,-6 137,56 100,56', 'var(--color-cq-top-hat-lit)') +
      P('64,42 136,42 137,52 63,52', 'var(--color-cq-red)') +
      P('52,56 148,56 140,66 60,66', 'var(--color-cq-top-hat)'),
  },
  // 3 crown
  {
    mode: 'perch',
    edge: flat(55),
    takesColour: false,
    crest: true,
    art: () =>
      P('66,64 134,64 138,30 120,46 100,22 80,46 62,30', 'var(--color-cq-gold)') +
      P('100,22 120,46 138,30 134,64 100,64', 'var(--color-cq-gold-shade)') +
      `<circle cx="100" cy="52" r="5" fill="var(--color-cq-red)"/><circle cx="78" cy="56" r="3.5" fill="var(--color-cq-blue)"/><circle cx="122" cy="56" r="3.5" fill="var(--color-cq-green)"/>`,
  },
  // 4 viking helmet
  {
    mode: 'cover',
    edge: flat(63),
    takesColour: false,
    art: () =>
      P('40,40 56,58 64,62 60,44 48,20', 'var(--color-cq-horn)') +
      P('160,40 144,58 136,62 140,44 152,20', 'var(--color-cq-horn-shade)') +
      `<path d="M62 70 Q62 22 100 20 Q138 22 138 70 Z" fill="var(--color-cq-helmet)"/><path d="M100 20 Q138 22 138 70 L100 70 Z" fill="var(--color-cq-helmet-shade)"/>` +
      P('60,62 140,62 140,72 60,72', 'var(--color-cq-brass)'),
  },
  // 5 chef's toque
  {
    mode: 'perch',
    edge: flat(57),
    takesColour: false,
    art: () =>
      `<circle cx="74" cy="24" r="18" fill="var(--color-cq-white)"/><circle cx="100" cy="14" r="20" fill="var(--color-cq-white)"/><circle cx="126" cy="24" r="18" fill="var(--color-cq-chef-puff-shade)"/>` +
      P('63,26 137,26 138,66 62,66', 'var(--color-cq-white)') +
      P('100,26 137,26 138,66 100,66', 'var(--color-cq-chef-shade)'),
  },
  // 6 party hat
  {
    mode: 'perch',
    edge: flat(57),
    takesColour: false,
    top: -13,
    art: () =>
      P('62,66 138,66 100,-4', 'var(--color-cq-party-red)') +
      P('100,-4 138,66 100,66', 'var(--color-cq-party-red-shade)') +
      P('84,30 116,30 120,40 80,40', 'var(--color-cq-gold)') +
      P('73,48 127,48 131,56 69,56', 'var(--color-cq-violet)') +
      `<circle cx="100" cy="-6" r="7" fill="var(--color-cq-teal)"/>`,
  },
  // 7 pompom beanie
  {
    mode: 'cover',
    edge: flat(63),
    takesColour: true,
    art: (c) =>
      `<path d="M62 68 Q62 16 100 16 Q138 16 138 68 Z" fill="${c}"/><path d="M100 16 Q138 16 138 68 L100 68 Z" fill="var(--color-cq-shade-12)"/>` +
      P('60,58 140,58 140,72 60,72', 'var(--color-cq-white)') +
      P('100,58 140,58 140,72 100,72', 'var(--color-cq-shade-06)') +
      `<circle cx="100" cy="12" r="10" fill="var(--color-cq-white)"/>`,
  },
  // 8 propeller cap: a rounded cap of four alternating panels, a button, a short centred visor
  {
    mode: 'cover',
    edge: flat(57),
    takesColour: false,
    art: () =>
      [
        [62, 81, 'var(--color-cq-party-red)'],
        [81, 100, 'var(--color-cq-blue)'],
        [100, 119, 'var(--color-cq-party-red)'],
        [119, 138, 'var(--color-cq-blue)'],
      ]
        .map(
          ([x1, x2, f]) =>
            `<path d="M100 24 Q${x1} 24 ${x1} 66 L${x2} 66 Q${x2} 24 100 24 Z" fill="${f}"/>`
        )
        .join('') +
      `<path d="M100 24 Q138 24 138 66 L100 66 Z" fill="${SHADE}"/>` +
      P('62,60 138,60 138,66 62,66', 'var(--color-cq-party-red-shade)') +
      P('78,66 122,66 128,71 72,71', 'var(--color-cq-party-red-shade)') +
      `<circle cx="100" cy="24" r="4.5" fill="var(--color-cq-gold)"/><rect x="98" y="14" width="4" height="10" fill="var(--color-cq-dark-grey)"/>` +
      `<g class="cq-prop"><ellipse cx="78" cy="15" rx="22" ry="4.6" fill="var(--color-cq-teal)" transform="rotate(-7 78 15)"/><ellipse cx="122" cy="12" rx="20" ry="4" fill="var(--color-cq-teal)" transform="rotate(-7 122 12)"/><ellipse cx="122" cy="12" rx="20" ry="4" fill="${SHADE}" transform="rotate(-7 122 12)"/><circle cx="100" cy="13.5" r="3.4" fill="var(--color-cq-gold)"/></g>`,
  },
  // 9 wizard hat
  {
    mode: 'cover',
    edge: flat(63),
    takesColour: false,
    top: -26,
    art: () =>
      P('100,-26 138,62 62,62', 'var(--color-cq-wizard)') +
      P('100,-26 138,62 100,62', 'var(--color-cq-wizard-shade)') +
      P('44,62 156,62 142,72 58,72', 'var(--color-cq-wizard-shade)') +
      `<polygon points="100,12 103,20 111,20 105,25 107,33 100,28 93,33 95,25 89,20 97,20" fill="var(--color-cq-gold)"/><circle cx="114" cy="44" r="3" fill="var(--color-cq-gold)"/><circle cx="88" cy="50" r="2.4" fill="var(--color-cq-gold)"/>`,
  },
  // 10 tricorn: the lower edge rises to a point over the forehead
  {
    mode: 'cover',
    edge: (x) => 61 - 11 * Math.max(0, 1 - Math.abs(x - 100) / 38),
    takesColour: false,
    art: () =>
      P('44,60 62,36 100,28 138,36 156,60 140,70 100,60 60,70', 'var(--color-cq-top-hat)') +
      P('100,28 138,36 156,60 140,70 100,60', 'var(--color-cq-top-hat-lit)') +
      P(
        '44,60 60,70 100,60 140,70 156,60 152,58 140,64 100,54 60,64 48,58',
        'var(--color-cq-gold)'
      ) +
      `<path d="M90 42 L110 42 M95 36 L105 48 M105 36 L95 48" stroke="var(--color-cq-white)" stroke-width="3"/>`,
  },
  // 11 flower crown
  {
    mode: 'perch',
    edge: flat(62),
    takesColour: false,
    crest: true,
    art: () =>
      [64, 78, 92, 108, 122, 136]
        .map(
          (x: number, i: number) =>
            `<ellipse cx="${x + (i % 2 ? 7 : -7)}" cy="${66 - (i % 2) * 5}" rx="6" ry="2.6" fill="var(--color-cq-green)"/>`
        )
        .join('') +
      [64, 78, 92, 108, 122, 136]
        .map(
          (x: number, i: number) =>
            `<circle cx="${x}" cy="${62 - (i % 2) * 5}" r="8" fill="${['var(--color-cq-pink)', 'var(--color-cq-gold)', 'var(--color-cq-violet)', 'var(--color-cq-party-red)', 'var(--color-cq-teal)', 'var(--color-cq-pink)'][i]}"/><circle cx="${x}" cy="${62 - (i % 2) * 5}" r="3" fill="var(--color-cq-white)"/>`
        )
        .join(''),
  },
  // 12 cowboy hat
  {
    mode: 'cover',
    edge: flat(61),
    takesColour: false,
    art: () =>
      P('36,58 164,58 150,70 50,70', 'var(--color-cq-cowboy-brim)') +
      `<path d="M63 60 Q63 22 82 22 Q100 30 118 22 Q137 22 137 60 Z" fill="var(--color-cq-cowboy)"/><path d="M100 28 Q108 26 118 22 Q137 22 137 60 L100 60 Z" fill="var(--color-cq-cowboy-brim)"/>` +
      P('63,50 137,50 137,58 63,58', 'var(--color-cq-band-brown)'),
  },
];

/* ================================ OUTFITS ================================ */

const BODY = '46,146 66,134 134,134 154,146 150,240 50,240';
const LEFT_HALF = '46,146 66,134 100,134 100,240 50,240';
const RIGHT_HALF = '100,134 134,134 154,146 150,240 100,240';
/** The torso, in one colour. */
const torso = (fill: string): string => P(BODY, fill);
/** The two tones of a torso: the right half shaded on a light colour, the left half lit on a dark one. */
const halves = (dark: boolean): string => (dark ? P(LEFT_HALF, LIT) : P(RIGHT_HALF, SHADE));
/** A mirrored pair: the left piece in `lit`, the right one in `shade`. */
const pair = (left: string, right: string, lit: string, shade: string): string =>
  P(left, lit) + P(right, shade);

export interface OutfitDef {
  /** The outfit is drawn in the outfit colour. */
  takesColour: boolean;
  /** A hood: worn up it replaces the hair it covers. */
  hood?: boolean;
  /** What hangs behind the body (a hood, a cape). */
  back?: (c: string, contrast: string, hatted: boolean) => string;
  /** The torso; `s` is the neck's skin colour for a neckline that shows it, `i` the colour's index. */
  art: (c: string, s: string, i: number) => string;
  /** Drawn over the head, under the hat: a hood worn up (only without a hat; with one it is rolled down by `back`). */
  front?: (c: string) => string;
}

const OUTFITS: readonly OutfitDef[] = [
  // 0 Grand uniforme: the original navy tunic, white diagonal lapel, gold buttons and epaulettes;
  // colour 0 is today's navy, the others mix the colour into the cloth, the shapes never change
  {
    takesColour: true,
    art: (c, _s, i) =>
      P(
        BODY,
        i === UNIFORM_NAVY_COLOUR
          ? 'var(--color-cq-navy)'
          : `color-mix(in srgb, var(--color-cq-navy) 52%, ${c})`
      ) +
      P(
        '100,134 134,134 154,146 150,240 100,240',
        i === 0
          ? 'var(--color-cq-navy-lit)'
          : `color-mix(in srgb, var(--color-cq-navy-lit) 52%, ${c})`
      ) +
      P('98,139 130,145 91,214', 'var(--color-cq-paper)') +
      [152, 168, 184, 200]
        .map(
          (y: number, i: number) =>
            `<circle cx="${63 + i * 3}" cy="${y}" r="3.6" fill="var(--color-cq-gold)"/><circle cx="${137 - i * 3}" cy="${y}" r="3.6" fill="var(--color-cq-gold-shade)"/>`
        )
        .join('') +
      `<path d="M52 143 L68 134 M148 143 L132 134" stroke="var(--color-cq-gold)" stroke-width="4" stroke-linecap="round"/>`,
  },
  // 1 Mariniere: cream, with stripes in the colour and a boat neck
  {
    takesColour: true,
    art: (c, s) =>
      torso('var(--color-cq-stripe-white)') +
      [150, 162, 174]
        .map((y: number) => `<rect x="46" y="${y}" width="108" height="6" fill="${c}"/>`)
        .join('') +
      P('76,134 124,134 117,143 100,147 83,143', s) +
      halves(false),
  },
  // 2 Smoking: black, a white shirt, satin lapels, a bow tie and a pocket square in the colour
  {
    takesColour: true,
    art: (c) =>
      torso('var(--color-cq-tuxedo)') +
      P('86,134 114,134 100,196', 'var(--color-cq-white)') +
      P('100,134 114,134 100,196', 'var(--color-cq-tuxedo-shirt-shade)') +
      P('70,134 86,134 100,194 90,176 80,150', LIT) +
      P('130,134 114,134 100,194 110,176 120,150', SHADE) +
      `<circle cx="100" cy="162" r="1.8" fill="var(--color-cq-tuxedo)"/><circle cx="100" cy="176" r="1.8" fill="var(--color-cq-tuxedo)"/>` +
      P('118,170 121,156 128,162 135,156 137,170', c) +
      P('76,134 99,144 76,154', c) +
      P('124,134 101,144 124,154', c) +
      P('124,134 101,144 124,154', SHADE) +
      P('94,138 106,138 106,150 94,150', c) +
      P('100,138 106,138 106,150 100,150', SHADE) +
      halves(true),
  },
  // 3 Sweat a capuche: the hood behind the neck, the rim, the strings
  {
    takesColour: true,
    back: (c) =>
      `<path d="M62 144 Q60 118 100 116 Q140 118 138 144 Z" fill="${c}"/><path d="M62 144 Q60 118 100 116 Q140 118 138 144 Z" fill="${SHADE}"/><path d="M62 144 Q60 118 100 116 Q140 118 138 144 Z" fill="${SHADE}"/>`,
    art: (c, s) =>
      torso(c) +
      `<path d="M76 134 Q100 162 124 134 Z" fill="${s}"/>` +
      `<path d="M72 134 Q100 168 128 134 L120 134 Q100 156 80 134 Z" fill="${c}"/><path d="M72 134 Q100 168 128 134 L120 134 Q100 156 80 134 Z" fill="${SHADE}"/>` +
      `<path d="M90 148 L89 172 M110 148 L111 172" stroke="var(--color-cq-white)" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
      `<circle cx="89" cy="174" r="2.6" fill="var(--color-cq-white)"/><circle cx="111" cy="174" r="2.6" fill="var(--color-cq-white)"/>` +
      halves(false),
  },
  // 4 Chemise hawaienne: flowers and leaves on the colour, an open collar
  {
    takesColour: true,
    art: (c, s) =>
      torso(c) +
      P('86,134 114,134 100,160', s) +
      (
        [
          [62, 160, 'var(--color-cq-red)'],
          [80, 174, 'var(--color-cq-gold)'],
          [124, 158, 'var(--color-cq-gold)'],
          [138, 176, 'var(--color-cq-red)'],
          [112, 180, 'var(--color-cq-red)'],
          [56, 180, 'var(--color-cq-gold)'],
        ] as [number, number, string][]
      )
        .map(
          ([x, y, k]) =>
            `<ellipse cx="${x + 8}" cy="${y + 4}" rx="6" ry="2.4" fill="var(--color-cq-green)" transform="rotate(-30 ${x + 8} ${y + 4})"/><circle cx="${x}" cy="${y}" r="6" fill="var(--color-cq-white)"/><circle cx="${x}" cy="${y}" r="2.2" fill="${k}"/>`
        )
        .join('') +
      P('66,134 86,134 100,160 92,162 74,146', c) +
      P('66,134 86,134 100,160 92,162 74,146', LIT) +
      P('66,134 86,134 100,160 92,162 74,146', LIT) +
      P('134,134 114,134 100,160 108,162 126,146', c) +
      P('134,134 114,134 100,160 108,162 126,146', SHADE) +
      halves(false),
  },
  // 5 Super-heros: a suit and a cape in the colour, a golden crest
  {
    takesColour: true,
    back: (_c, contrast) =>
      P('52,136 148,136 182,212 18,212', contrast) + P('100,136 148,136 182,212 100,212', SHADE),
    art: (c) =>
      torso(c) +
      `<polygon points="84,150 116,150 116,168 100,184 84,168" fill="var(--color-cq-gold)" stroke="var(--color-cq-ink)" stroke-width="2.4" stroke-linejoin="round"/>` +
      P('100,150 116,150 116,168 100,184', 'var(--color-cq-gold-shade)') +
      P('104,155 92,169 99,169 96,181 110,163 102,163', 'var(--color-cq-red)') +
      P('84,134 100,141 116,134 111,134 100,137 89,137', 'var(--color-cq-gold)') +
      `<circle cx="66" cy="139" r="3.4" fill="var(--color-cq-gold)"/><circle cx="134" cy="139" r="3.4" fill="var(--color-cq-gold-shade)"/>` +
      halves(false),
  },
  // 6 Blouse de labo: a white coat open on a shirt in the colour, a pocket with pens
  {
    takesColour: true,
    art: (c) =>
      torso('var(--color-cq-coat)') +
      P(RIGHT_HALF, 'var(--color-cq-coat-shade)') +
      P('86,134 114,134 100,178', c) +
      P('100,134 114,134 100,178', SHADE) +
      P('66,134 86,134 99,182 88,174 76,150', 'var(--color-cq-coat-pocket)') +
      P('134,134 114,134 101,182 112,174 124,150', 'var(--color-cq-coat-shade)') +
      P('134,134 114,134 101,182 112,174 124,150', SHADE) +
      `<rect x="114" y="162" width="20" height="16" fill="var(--color-cq-coat-pocket)"/><rect x="118" y="153" width="3" height="16" fill="var(--color-cq-red)"/><rect x="124" y="155" width="3" height="14" fill="var(--color-cq-hero-blue)"/>`,
  },
  // 7 Armure: steel with a tabard in the colour
  {
    takesColour: true,
    art: (c) =>
      torso('var(--color-cq-armour)') +
      P(RIGHT_HALF, 'var(--color-cq-armour-shade)') +
      pair(
        '70,146 100,146 100,200 76,200',
        '100,146 130,146 124,200 100,200',
        'var(--color-cq-armour-lit)',
        'var(--color-cq-armour-shade)'
      ) +
      P('84,146 116,146 114,200 86,200', c) +
      P('100,146 116,146 114,200 100,200', SHADE) +
      P('84,146 86,146 88,200 86,200', 'var(--color-cq-gold)') +
      P('114,146 116,146 114,200 112,200', 'var(--color-cq-gold-shade)') +
      P('90,154 100,162 110,154 110,160 100,168 90,160', 'var(--color-cq-white)') +
      P('90,167 100,175 110,167 110,173 100,181 90,173', 'var(--color-cq-white)') +
      pair(
        '76,134 100,134 100,146 82,146',
        '100,134 124,134 118,146 100,146',
        'var(--color-cq-armour-lit)',
        'var(--color-cq-armour-shade)'
      ) +
      `<path d="M42 154 Q40 128 66 131 Q80 133 80 154 Z" fill="var(--color-cq-armour-lit)"/><path d="M158 154 Q160 128 134 131 Q120 133 120 154 Z" fill="var(--color-cq-armour)"/><path d="M158 154 Q160 128 134 131 Q120 133 120 154 Z" fill="${SHADE}"/>` +
      `<path d="M44 146 L78 146 M156 146 L122 146" stroke="var(--color-cq-armour-dark)" stroke-width="1.6"/>` +
      [
        [56, 140],
        [144, 140],
        [84, 156],
        [116, 156],
      ]
        .map(
          ([x, y]: number[]) =>
            `<circle cx="${x}" cy="${y}" r="2.4" fill="var(--color-cq-armour-dark)"/>`
        )
        .join(''),
  },
  // 8 Costume de dino: a hooded onesie in the colour. Worn up (no hat) the hood covers the top of the
  // head and frames the face like an open mouth: snout, two eyes, teeth, a row of back spikes. With a
  // hat the hood is rolled down on the shoulders and the hair stays. A pale banded belly.
  {
    takesColour: true,
    hood: true,
    back: (c, _contrast, hatted) =>
      hatted
        ? [
            [50, 144],
            [59, 139],
            [150, 144],
            [141, 139],
          ]
            .map(([x, y]: number[]) => {
              const pts = `${x - 7},${y + 8} ${x + 7},${y + 8} ${x},${y - 12}`;
              return `<polygon points="${pts}" fill="${c}"/><polygon points="${pts}" fill="${SHADE}"/><polygon points="${pts}" fill="${SHADE}"/>`;
            })
            .join('') +
          `<path d="M62 144 Q60 118 100 116 Q140 118 138 144 Z" fill="${c}"/><path d="M62 144 Q60 118 100 116 Q140 118 138 144 Z" fill="${SHADE}"/>`
        : [72, 86, 100, 114, 128]
            .map((x: number, i: number) => {
              const base = 30 - Math.abs(2 - i) * 3;
              const tip = 4 + Math.abs(2 - i) * 8;
              const pts = `${x - 7},${base} ${x + 7},${base} ${x},${tip}`;
              return `<polygon points="${pts}" fill="${c}"/><polygon points="${pts}" fill="${SHADE}"/><polygon points="${pts}" fill="${SHADE}"/>`;
            })
            .join('') +
          `<circle cx="100" cy="80" r="56" fill="${c}"/><circle cx="100" cy="80" r="56" fill="${SHADE}"/><circle cx="100" cy="80" r="56" fill="${SHADE}"/>`,
    front: (c) => {
      const hood =
        'M43 80 A57 57 0 1 0 157 80 A57 57 0 1 0 43 80 Z M64 96 A36 40 0 1 0 136 96 A36 40 0 1 0 64 96 Z';
      const eye = (x: number) =>
        `<circle cx="${x}" cy="40" r="7.5" fill="var(--color-cq-white)"/><circle cx="${x + (x < 100 ? 1.5 : -1.5)}" cy="41" r="3.4" fill="var(--color-cq-pupil)"/>`;
      const teeth = [78, 88, 100, 112, 122]
        .map((x: number) => {
          const y = 96 - 40 * Math.sqrt(1 - ((x - 100) / 36) ** 2);
          return P(
            `${x - 4.5},${(y - 1).toFixed(1)} ${x + 4.5},${(y - 1).toFixed(1)} ${x},${(y + 8).toFixed(1)}`,
            'var(--color-cq-white)'
          );
        })
        .join('');
      return (
        `<path d="${hood}" fill-rule="evenodd" fill="${c}"/>` +
        `<path d="M100 23 A57 57 0 0 1 100 137 L100 136 A36 40 0 0 0 100 56 Z" fill="${SHADE}"/>` +
        `<ellipse cx="100" cy="35" rx="21" ry="11" fill="var(--color-cq-white)" fill-opacity=".24"/>` +
        `<circle cx="93" cy="33" r="2" fill="${SHADE}"/><circle cx="107" cy="33" r="2" fill="${SHADE}"/>` +
        eye(76) +
        eye(124) +
        teeth
      );
    },
    art: (c) =>
      torso(c) +
      [
        [84, 148],
        [116, 148],
        [80, 164],
        [120, 164],
        [100, 160],
        [92, 176],
        [108, 176],
      ]
        .map(
          ([x, y]: number[]) =>
            `<rect x="${x - 9}" y="${y - 5}" width="18" height="10" rx="5" fill="var(--color-cq-white)" fill-opacity=".4"/>`
        )
        .join('') +
      halves(false),
  },
  // 9 Cire: a raincoat in the colour with a storm collar, snaps and a pocket flap
  {
    takesColour: true,
    back: (c) =>
      `<path d="M66 142 Q100 120 134 142 L128 152 L72 152 Z" fill="${c}"/><path d="M66 142 Q100 120 134 142 L128 152 L72 152 Z" fill="${SHADE}"/><path d="M66 142 Q100 120 134 142 L128 152 L72 152 Z" fill="${SHADE}"/>`,
    art: (c) =>
      torso(c) +
      `<rect x="99" y="146" width="2" height="94" fill="${SHADE}"/><rect x="99" y="146" width="2" height="94" fill="${SHADE}"/>` +
      [156, 170]
        .map((y: number) => `<circle cx="108" cy="${y}" r="3" fill="var(--color-cq-dark-grey)"/>`)
        .join('') +
      P('112,164 136,164 134,174 114,174', SHADE) +
      P('70,134 88,134 94,152 72,150', c) +
      P('70,134 88,134 94,152 72,150', LIT) +
      P('130,134 112,134 106,152 128,150', c) +
      P('130,134 112,134 106,152 128,150', SHADE) +
      halves(false),
  },
];
function face(m: Face, a: number, hc: string): string {
  let s = `<circle cx="82" cy="104" r="5" fill="var(--color-cq-blush)" opacity="${m.bl}"/><circle cx="118" cy="104" r="5" fill="var(--color-cq-blush)" opacity="${m.bl}"/>`;
  s += `<path d="${m.br}" stroke="${hc}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
  if (a !== 2 && a !== 8)
    s += `<path d="${m.ey}" stroke="var(--color-cq-pupil)" stroke-width="3.4" stroke-linecap="round" fill="none"/>`;
  s += m.mo.endsWith('Z')
    ? `<path d="${m.mo}" fill="var(--color-cq-mouth-open)" stroke="var(--color-cq-mouth)" stroke-width="2"/>`
    : `<path d="${m.mo}" stroke="var(--color-cq-mouth)" stroke-width="2.6" stroke-linecap="round" fill="none"/>`;
  switch (a) {
    case 1:
      s += `<rect x="73" y="81" width="24" height="14" rx="3" fill="var(--color-cq-white)" fill-opacity=".3" stroke="var(--color-cq-glasses-iron)" stroke-width="2.2"/><rect x="103" y="81" width="24" height="14" rx="3" fill="var(--color-cq-white)" fill-opacity=".3" stroke="var(--color-cq-glasses-iron)" stroke-width="2.2"/><line x1="97" y1="86" x2="103" y2="86" stroke="var(--color-cq-glasses-iron)" stroke-width="2.2"/>`;
      break;
    case 2:
      s +=
        P('70,80 98,80 94,96 74,96', 'var(--color-cq-black)') +
        P('102,80 130,80 126,96 106,96', 'var(--color-cq-black)') +
        `<line x1="96" y1="84" x2="104" y2="84" stroke="var(--color-cq-black)" stroke-width="3"/><line x1="76" y1="84" x2="84" y2="84" stroke="var(--color-cq-white)" stroke-width="2" opacity=".5"/>`;
      break;
    case 3:
      s += `<circle cx="115" cy="88" r="10" fill="var(--color-cq-white)" fill-opacity=".25" stroke="var(--color-cq-brass)" stroke-width="2.4"/><path d="M124 92 Q130 110 126 124" stroke="var(--color-cq-brass)" stroke-width="1.4" fill="none"/>`;
      break;
    case 4:
      s += `<path d="M86 104 Q93 98 100 102 Q107 98 114 104 Q118 108 122 104 Q116 112 108 107 Q100 110 92 107 Q84 112 78 104 Q82 108 86 104Z" fill="${hc}"/>`;
      break;
    case 5:
      s +=
        P('66,96 80,112 100,116 120,112 134,96 132,122 116,140 100,144 84,140 68,122', hc) +
        P('100,116 120,112 134,96 132,122 116,140 100,144', 'var(--color-cq-shade-12)') +
        `<path d="M92 112 Q100 118 108 112" stroke="var(--color-cq-mouth)" stroke-width="2.6" fill="none" stroke-linecap="round"/>`;
      break;
    case 6:
      s += `<ellipse cx="115" cy="88" rx="10" ry="8" fill="var(--color-cq-black)"/><path d="M66 76 L134 96" stroke="var(--color-cq-black)" stroke-width="2.4"/>`;
      break;
    case 7:
      s += `<circle cx="100" cy="100" r="7" fill="var(--color-cq-red)"/><circle cx="98" cy="98" r="2" fill="var(--color-cq-white)" opacity=".7"/>`;
      break;
    case 8:
      s +=
        [85, 115]
          .map(
            (x: number) =>
              `<path d="M${x} 96 L${x - 11} 85 Q${x - 11} 77 ${x - 4} 78 Q${x} 79 ${x} 83 Q${x} 79 ${x + 4} 78 Q${x + 11} 77 ${x + 11} 85 Z" fill="var(--color-cq-pink)" stroke="var(--color-cq-heart-rim)" stroke-width="1.6"/>`
          )
          .join('') +
        `<line x1="96" y1="84" x2="104" y2="84" stroke="var(--color-cq-heart-rim)" stroke-width="2"/>`;
      break;
  }
  return s;
}

/**
 * Moves every `fill` / `stroke` whose value is a `var(--token)` into one `style` per element: the
 * way Le Pic sets its token colours, and the one every engine resolves (an SVG presentation attribute
 * holding `var()` is not reliable everywhere).
 */
function inlineTokenPaints(svg: string): string {
  return svg.replace(/<[a-z]+\s[^>]*>/g, (tag) => {
    const declarations: string[] = [];
    const bare = tag.replace(
      /\s(fill|stroke)="(var\([^"]*\)|color-mix\([^"]*\))"/g,
      (_all, property: string, value: string) => {
        // A colour the engine may not know (`color-mix`) comes after a plain `var()` it falls back to.
        const fallback = value.startsWith('color-mix')
          ? /var\([^)]*\)/.exec(value)?.[0]
          : undefined;
        if (fallback) declarations.push(property + ':' + fallback);
        declarations.push(property + ':' + value);
        return '';
      }
    );
    if (declarations.length === 0) return tag;
    return bare.replace(/(\/?>)$/, ' style="' + declarations.join(';') + '"$1');
  });
}

/**
 * Whether the picker has anything to offer on a row for the choices made so far: a row is shown if and
 * only if changing it changes the drawing (`character.test.ts` proves it by comparing the SVGs). Skin,
 * hair, hat and accessory always draw something different; the hair colour always does, since the
 * eyebrows take it; the outfit colour only when the outfit or the hat is drawn in it. The ONE
 * declaration is `takesColour` on the outfit and hat tables above.
 */
export function characterDrawsField(
  spec: CanaquizCharacter,
  field: CharacterField,
  tables: CharacterTables = CHARACTER_TABLES
): boolean {
  if (field !== 'outfitColor') return true;
  return (
    (tables.outfits[spec.outfit]?.takesColour ?? false) ||
    (tables.hats[spec.hat]?.takesColour ?? false)
  );
}

/** The tables the drawing reads; a test passes stubs to prove the picker logic against an outfit that takes no colour. */
export interface CharacterTables {
  hats: readonly (HatDef | null)[];
  outfits: readonly OutfitDef[];
}
export const CHARACTER_TABLES: CharacterTables = { hats: HATS, outfits: OUTFITS };

/**
 * The picker rows that have something to offer for `spec`, in their order. A hidden row keeps its
 * stored value (nothing here edits the spec); "Au hasard" still draws every slot.
 */
export function slotsDrawn<T extends { field: CharacterField }>(
  slots: readonly T[],
  spec: CanaquizCharacter
): T[] {
  return slots.filter((slot) => characterDrawsField(spec, slot.field));
}

/** The one drawing: a character as an SVG string, viewBox `22 -44 156 228`. Built only from catalogue indices and tokens. */
export function characterSvg(
  requested: CanaquizCharacter,
  mood: CharacterMood,
  tables: CharacterTables = CHARACTER_TABLES
): string {
  // A spec this build cannot draw (a stale or hostile value) is the default character, said at warn,
  // never an exception inside a render.
  const checked = validateCharacter(requested);
  if (!checked.ok)
    Log.w('CANAQUIZ', `character not drawable (${checked.refusal.reason}), default drawn`);
  const spec = checked.ok ? checked.character : DEFAULT_CHARACTER;
  const [s1, s2] = SKINS[spec.skin];
  const hc = HAIR_COLORS[spec.hairColor];
  const oc = OUTFIT_COLORS[spec.outfitColor];
  const m = FACES[mood] ?? FACES.happy;
  const hat = tables.hats[spec.hat];
  const outfit = tables.outfits[spec.outfit];
  // A hat rides on a hair with volume (an afro is never squashed: no hat removes hair); on any other
  // hair a covering hat turns it into a band under the hat, a perching one leaves the dome.
  const rides = hat !== null && (hat.mode === 'perch' || HAIR_LIFT[spec.hair] > 0);
  const covering = hat !== null && !rides ? hat : null;
  const lift = Math.max(9, Math.min(9 + (rides ? HAIR_LIFT[spec.hair] : 0), (hat?.top ?? 0) + 42));
  const hooded = outfit.hood === true && hat === null;
  const crest = !hooded && (hat === null || hat.crest === true);
  const rawFront = hairFront(spec.hair, hc, covering?.edge ?? null, hat === null && !hooded, crest);
  // The mohawk's stubble, and the fronts that merge into their own volume, get no edge of their own.
  const front = [2, 3, 5].includes(spec.hair) ? rawFront : edged(rawFront, hc);
  return inlineTokenPaints(
    `<svg viewBox="22 -44 156 228" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${hooded && (spec.hair === 3 || spec.hair === 4) ? '' : edged(hairBack(spec.hair, hc, covering !== null), hc)}${outfit.back?.(oc, OUTFIT_COLORS[(spec.outfitColor + 3) % OUTFIT_COLORS.length], hat !== null) ?? ''}${outfit.art(oc, s2, spec.outfitColor)}${P('88,112 112,112 112,134 88,134', s2)}<path d="M64 96 L63 66 Q63 37 100 35 Q137 37 137 66 L136 96 L120 118 L100 124 L80 118 Z" fill="${s1}"/><path d="M100 35 Q137 37 137 66 L136 96 L120 118 L100 124 Z" fill="${s2}"/>${P('64,80 58,84 60,94 65,96', s2)}${P('136,80 142,84 140,94 135,96', s2)}${face(m, spec.accessory, hc)}${front}${hooded ? (outfit.front?.(oc) ?? '') : ''}${hat ? `<g transform="translate(0,-${lift})">${hat.art(oc)}</g>` : ''}</svg>`
  );
}
