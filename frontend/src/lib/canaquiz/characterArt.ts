import { Log } from '$lib/utils/Log';
import {
  DEFAULT_CHARACTER,
  validateCharacter,
  type CanaquizCharacter,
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
function hairBack(h: number, c: string): string {
  if (h === 3)
    return `<circle cx="100" cy="66" r="54" fill="${c}"/><circle cx="64" cy="96" r="18" fill="${c}"/><circle cx="136" cy="96" r="18" fill="${c}"/>`;
  if (h === 5) return P('60,66 140,66 150,150 120,140 100,72 80,140 50,150', c);
  if (h === 4)
    return `<circle cx="52" cy="78" r="16" fill="${c}"/><circle cx="148" cy="78" r="16" fill="${c}"/>`;
  return '';
}
function hairFront(h: number, c: string, hat: boolean): string {
  const side =
    P('64,68 80,68 75,74 69,80 64,84 63,76', c) + P('136,68 120,68 125,74 131,80 136,84 137,76', c);
  const dome = hat
    ? ''
    : `<path d="M62 72 L62 64 Q62 34 100 32 Q138 34 138 64 L138 72 Z" fill="${c}"/>`;
  if (h === 0) return '';
  if (h === 1)
    return side + dome + P('68,70 132,70 129,77 120,73.5 111,78 101,73.5 91,78 81,73.5 72,77', c);
  if (h === 2) return side + (hat ? '' : P('90,40 110,40 114,-2 104,10 100,-12 96,10 86,-2', c));
  if (h === 3) return P('64,64 136,64 132,76 120,70 100,76 80,70 68,76', c);
  if (h === 4) return side + dome + P('66,66 134,66 132,74 100,70 68,74', c);
  if (h === 5)
    return (
      (hat
        ? ''
        : `<path d="M62 80 L62 64 Q62 34 100 32 Q138 34 138 64 L138 80 L100 70 Z" fill="${c}"/>`) +
      P('64,62 136,62 134,80 100,70 66,80', c)
    );
  if (h === 6) return side + dome + (hat ? '' : P('98,36 114,12 128,20 112,26 118,36', c));
  return '';
}
function hatArt(k: number, c: string): string {
  switch (k) {
    case 1:
      return (
        P('68,14 132,14 136,56 64,56', 'var(--color-cq-navy)') +
        P('100,14 132,14 136,56 100,56', 'var(--color-cq-navy-lit)') +
        P('64,52 136,52 136,62 64,62', 'var(--color-cq-gold)') +
        P('60,62 140,62 132,71 68,71', 'var(--color-cq-ink)') +
        P('68,14 132,14 133,24 67,24', 'var(--color-cq-cap-band)')
      );
    case 2:
      return (
        P('72,-6 128,-6 130,56 70,56', 'var(--color-cq-top-hat)') +
        P('100,-6 128,-6 130,56 100,56', 'var(--color-cq-top-hat-lit)') +
        P('70,42 130,42 130,52 70,52', 'var(--color-cq-red)') +
        P('52,56 148,56 140,66 60,66', 'var(--color-cq-top-hat)')
      );
    case 3:
      return (
        P('66,64 134,64 138,30 120,46 100,22 80,46 62,30', 'var(--color-cq-gold)') +
        P('100,22 120,46 138,30 134,64 100,64', 'var(--color-cq-gold-shade)') +
        `<circle cx="100" cy="52" r="5" fill="var(--color-cq-red)"/><circle cx="78" cy="56" r="3.5" fill="var(--color-cq-blue)"/><circle cx="122" cy="56" r="3.5" fill="var(--color-cq-green)"/>`
      );
    case 4:
      return (
        P('40,40 56,58 64,62 60,44 48,20', 'var(--color-cq-paper)') +
        P('160,40 144,58 136,62 140,44 152,20', 'var(--color-cq-horn-shade)') +
        `<path d="M62 70 Q62 22 100 20 Q138 22 138 70 Z" fill="var(--color-cq-helmet)"/><path d="M100 20 Q138 22 138 70 L100 70 Z" fill="var(--color-cq-helmet-shade)"/>` +
        P('60,62 140,62 140,72 60,72', 'var(--color-cq-brass)')
      );
    case 5:
      return (
        `<circle cx="80" cy="22" r="16" fill="var(--color-cq-white)"/><circle cx="100" cy="14" r="18" fill="var(--color-cq-white)"/><circle cx="120" cy="22" r="16" fill="var(--color-cq-chef-puff-shade)"/>` +
        P('70,26 130,26 128,66 72,66', 'var(--color-cq-white)') +
        P('100,26 130,26 128,66 100,66', 'var(--color-cq-chef-shade)')
      );
    case 6:
      return (
        P('70,66 130,66 100,-4', 'var(--color-cq-party-red)') +
        P('100,-4 130,66 100,66', 'var(--color-cq-party-red-shade)') +
        P('84,30 116,30 120,40 80,40', 'var(--color-cq-gold)') +
        P('76,48 124,48 127,56 73,56', 'var(--color-cq-violet)') +
        `<circle cx="100" cy="-6" r="7" fill="var(--color-cq-teal)"/>`
      );
    case 7:
      return (
        `<path d="M62 68 Q62 16 100 16 Q138 16 138 68 Z" fill="${c}"/><path d="M100 16 Q138 16 138 68 L100 68 Z" fill="var(--color-cq-shade-12)"/>` +
        P('60,58 140,58 140,72 60,72', 'var(--color-cq-white)') +
        `<circle cx="100" cy="12" r="10" fill="var(--color-cq-white)"/>`
      );
    case 8:
      return (
        `<path d="M64 66 Q64 28 100 28 Q136 28 136 66 Z" fill="var(--color-cq-party-red)"/><path d="M100 28 Q136 28 136 66 L100 66 Z" fill="var(--color-cq-party-red-shade)"/><path d="M100 28 Q118 28 128 46 L100 46 Z" fill="var(--color-cq-blue)"/><path d="M100 28 Q82 28 72 46 L100 46 Z" fill="var(--color-cq-gold)"/>` +
        P('100,60 156,62 158,70 100,68', 'var(--color-cq-party-red-shade)') +
        `<rect x="98" y="14" width="4" height="14" fill="var(--color-cq-dark-grey)"/><g class="cq-prop"><ellipse cx="100" cy="13" rx="24" ry="4" fill="var(--color-cq-teal)"/></g>`
      );
    case 9:
      return (
        P('100,-26 138,62 62,62', 'var(--color-cq-wizard)') +
        P('100,-26 138,62 100,62', 'var(--color-cq-wizard-shade)') +
        P('44,62 156,62 142,72 58,72', 'var(--color-cq-wizard-shade)') +
        `<polygon points="100,12 103,20 111,20 105,25 107,33 100,28 93,33 95,25 89,20 97,20" fill="var(--color-cq-gold)"/><circle cx="114" cy="44" r="3" fill="var(--color-cq-gold)"/><circle cx="88" cy="50" r="2.4" fill="var(--color-cq-gold)"/>`
      );
    case 10:
      return (
        P('48,56 100,26 152,56 140,70 100,58 60,70', 'var(--color-cq-top-hat)') +
        P('100,26 152,56 140,70 100,58', 'var(--color-cq-top-hat-lit)') +
        `<path d="M90 46 L110 46 M95 40 L105 52 M105 40 L95 52" stroke="var(--color-cq-white)" stroke-width="3"/>`
      );
    case 11:
      return [64, 78, 92, 108, 122, 136]
        .map(
          (x: number, i: number) =>
            `<circle cx="${x}" cy="${62 - (i % 2) * 5}" r="8" fill="${['var(--color-cq-pink)', 'var(--color-cq-gold)', 'var(--color-cq-violet)', 'var(--color-cq-party-red)', 'var(--color-cq-teal)', 'var(--color-cq-pink)'][i]}"/><circle cx="${x}" cy="${62 - (i % 2) * 5}" r="3" fill="var(--color-cq-white)"/>`
        )
        .join('');
    case 12:
      return (
        P('36,58 164,58 150,70 50,70', 'var(--color-cq-cowboy-brim)') +
        `<path d="M70 60 Q68 22 84 22 Q100 30 116 22 Q132 22 130 60 Z" fill="var(--color-cq-cowboy)"/><path d="M100 28 Q108 26 116 22 Q132 22 130 60 L100 60 Z" fill="var(--color-cq-cowboy-brim)"/>` +
        P('70,50 130,50 130,58 70,58', 'var(--color-cq-band-brown)')
      );
  }
  return '';
}
function outfitBack(o: number, c: string): string {
  if (o === 5) return P('56,140 144,140 168,236 32,236', 'var(--color-cq-red)');
  if (o === 3) return `<path d="M64 140 Q100 116 136 140 L130 150 L70 150 Z" fill="${c}"/>`;
  return '';
}
function outfitArt(o: number, c: string): string {
  const body = '46,146 66,134 134,134 154,146 150,240 50,240',
    lit = '100,134 134,134 154,146 150,240 100,240';
  const shade = P(lit, 'var(--color-cq-lit-12)');
  switch (o) {
    case 0:
      return (
        P(body, 'var(--color-cq-navy)') +
        P(lit, 'var(--color-cq-navy-lit)') +
        P('98,139 130,145 91,214', 'var(--color-cq-paper)') +
        [152, 168, 184, 200]
          .map(
            (y: number, i: number) =>
              `<circle cx="${63 + i * 3}" cy="${y}" r="3.6" fill="var(--color-cq-gold)"/><circle cx="${137 - i * 3}" cy="${y}" r="3.6" fill="var(--color-cq-gold-shade)"/>`
          )
          .join('') +
        `<path d="M52 143 L68 134 M148 143 L132 134" stroke="var(--color-cq-gold)" stroke-width="4" stroke-linecap="round"/>`
      );
    case 1:
      return (
        P(body, 'var(--color-cq-stripe-white)') +
        [150, 164, 178, 192, 206, 220]
          .map(
            (y: number) =>
              `<rect x="46" y="${y}" width="108" height="6" fill="var(--color-cq-stripe-blue)"/>`
          )
          .join('') +
        P(lit, 'var(--color-cq-shade-06)')
      );
    case 2:
      return (
        P(body, 'var(--color-cq-tuxedo)') +
        P('86,134 114,134 100,196', 'var(--color-cq-white)') +
        P('100,134 114,134 100,196', 'var(--color-cq-tuxedo-shirt-shade)') +
        P('88,142 100,148 88,154', 'var(--color-cq-red)') +
        P('112,142 100,148 112,154', 'var(--color-cq-red-shade)') +
        `<circle cx="100" cy="148" r="3" fill="var(--color-cq-red)"/>` +
        P(lit, 'var(--color-cq-lit-05)')
      );
    case 3:
      return (
        P(body, c) +
        shade +
        `<path d="M92 140 L90 170 M108 140 L110 170" stroke="var(--color-cq-white)" stroke-width="2.6" stroke-linecap="round"/>` +
        P('74,196 126,196 122,222 78,222', 'var(--color-cq-shade-12)')
      );
    case 4:
      return (
        P(body, 'var(--color-cq-orange)') +
        shade +
        (
          [
            [64, 160, 'var(--color-cq-yellow-soft)'],
            [90, 184, 'var(--color-cq-white)'],
            [120, 156, 'var(--color-cq-yellow-soft)'],
            [132, 200, 'var(--color-cq-white)'],
            [74, 214, 'var(--color-cq-yellow-soft)'],
            [112, 222, 'var(--color-cq-white)'],
          ] as [number, number, string][]
        )
          .map(
            ([x, y, f]) =>
              `<circle cx="${x}" cy="${y}" r="6" fill="${f}"/><circle cx="${x}" cy="${y}" r="2" fill="var(--color-cq-red)"/>`
          )
          .join('') +
        P('84,134 100,156 116,134', 'var(--color-cq-collar-skin)')
      );
    case 5:
      return (
        P(body, 'var(--color-cq-hero-blue)') +
        P(lit, 'var(--color-cq-hero-blue-shade)') +
        `<circle cx="100" cy="178" r="20" fill="var(--color-cq-gold)"/>` +
        P('104,162 92,180 100,180 96,194 110,174 102,174', 'var(--color-cq-red)') +
        P('50,219 150,219 150,229 50,229', 'var(--color-cq-gold)')
      );
    case 6:
      return (
        P(body, 'var(--color-cq-coat)') +
        P(lit, 'var(--color-cq-coat-shade)') +
        P('84,134 100,170 116,134', 'var(--color-cq-coat-tie)') +
        P('70,134 92,134 100,200', 'var(--color-cq-coat-pocket)') +
        `<rect x="114" y="160" width="20" height="16" fill="var(--color-cq-coat-pocket)"/><rect x="118" y="150" width="3" height="16" fill="var(--color-cq-red)"/><rect x="124" y="152" width="3" height="14" fill="var(--color-cq-hero-blue)"/>`
      );
    case 7:
      return (
        P(body, 'var(--color-cq-armour)') +
        P(lit, 'var(--color-cq-armour-shade)') +
        P('64,134 136,134 128,166 72,166', 'var(--color-cq-armour-lit)') +
        [
          [64, 150],
          [136, 150],
          [70, 200],
          [130, 200],
          [100, 180],
        ]
          .map(
            ([x, y]: number[]) =>
              `<circle cx="${x}" cy="${y}" r="3" fill="var(--color-cq-armour-dark)"/>`
          )
          .join('') +
        P('50,206 150,206 150,214 50,214', 'var(--color-cq-armour-dark)')
      );
    case 8:
      return (
        P(body, 'var(--color-cq-green)') +
        P(lit, 'var(--color-cq-dino-shade)') +
        `<ellipse cx="100" cy="192" rx="26" ry="34" fill="var(--color-cq-dino-belly)"/>` +
        [52, 64, 136, 148]
          .map((x: number) =>
            P(
              `${x - 6},${x < 100 ? 150 : 150} ${x},${x < 100 ? 130 : 130} ${x + 6},150`,
              'var(--color-cq-orange)'
            )
          )
          .join('')
      );
    case 9:
      return (
        P(body, 'var(--color-cq-raincoat)') +
        P(lit, 'var(--color-cq-raincoat-shade)') +
        `<rect x="98" y="134" width="4" height="106" fill="var(--color-cq-raincoat-seam)"/>` +
        [156, 176, 196]
          .map((y: number) => `<circle cx="108" cy="${y}" r="3" fill="var(--color-cq-dark-grey)"/>`)
          .join('') +
        P('80,134 100,146 120,134', 'var(--color-cq-raincoat-shade)')
      );
  }
  return '';
}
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
      /\s(fill|stroke)="(var\([^"]*\))"/g,
      (_all, property: string, value: string) => {
        declarations.push(property + ':' + value);
        return '';
      }
    );
    if (declarations.length === 0) return tag;
    return bare.replace(/(\/?>)$/, ' style="' + declarations.join(';') + '"$1');
  });
}

/** The one drawing: a character as an SVG string, viewBox `22 -44 156 228`. Built only from catalogue indices and tokens. */
export function characterSvg(requested: CanaquizCharacter, mood: CharacterMood): string {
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
  return inlineTokenPaints(
    `<svg viewBox="22 -44 156 228" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${hairBack(spec.hair, hc)}${outfitBack(spec.outfit, oc)}${outfitArt(spec.outfit, oc)}${P('88,112 112,112 112,134 88,134', s2)}<path d="M64 96 L63 66 Q63 37 100 35 Q137 37 137 66 L136 96 L120 118 L100 124 L80 118 Z" fill="${s1}"/><path d="M100 35 Q137 37 137 66 L136 96 L120 118 L100 124 Z" fill="${s2}"/>${P('64,80 58,84 60,94 65,96', s2)}${P('136,80 142,84 140,94 135,96', s2)}${face(m, spec.accessory, hc)}${hairFront(spec.hair, hc, spec.hat > 0)}<g transform="translate(0,-9)">${hatArt(spec.hat, oc)}</g></svg>`
  );
}
