/**
 * THE SMALL PATTERNS OF THE DECORATED BACKDROPS: five per section, drawn as outlines on a 24 x 24
 * grid (stroke widths and colours come from CSS tokens, never from here).
 *
 * `desktop` places a motif in a side gutter in percent of the layer (denser toward the edges, none
 * behind the central column); `phone` is the place of the first three on a narrow screen, below the title band,
 * the other two being hidden there. Positions are fixed, never random: one page paints the same
 * every time.
 */
import type { BackdropSection } from './backdropSection';

/** Every motif's strokes, as SVG path data. */
export const MOTIF_PATHS = {
  megaphone: [
    'M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z',
    'M15 9a4 4 0 0 1 0 6',
    'M18 6.5a8 8 0 0 1 0 11',
  ],
  picture: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 3-3 4 4', 'M9 8.5h.01'],
  heart: ['M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z'],
  sparkle: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
  calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
  pin: ['M12 21s-6-5.5-6-10a6 6 0 0 1 12 0c0 4.5-6 10-6 10z', 'M12 9.5h.01'],
  ticket: ['M3 8h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z', 'M14 8v10'],
  hourglass: ['M7 3h10', 'M7 21h10', 'M8 3v3l4 6-4 6v3', 'M16 3v3l-4 6 4 6v3'],
  clock: ['M12 3a9 9 0 1 0 .01 0z', 'M12 7v5l3 2'],
  bubble: ['M4 5h16v11H9l-5 4z'],
  smile: ['M12 3a9 9 0 1 0 .01 0z', 'M8 14a5 5 0 0 0 8 0', 'M9 9.5h.01', 'M15 9.5h.01'],
  send: ['M21 3L3 11l7 3 3 7z', 'M10 14L21 3'],
  hash: ['M5 9h14', 'M5 15h14', 'M10 4L8 20', 'M16 4l-2 16'],
  users: [
    'M9 11a3 3 0 1 0 .01 0z',
    'M3 20a6 6 0 0 1 12 0',
    'M17 8a3 3 0 0 1 0 6',
    'M18 20h3a5 5 0 0 0-3-4.5',
  ],
  flag: ['M5 21V4', 'M5 4h12l-2 4 2 4H5'],
  star: ['M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z'],
  envelope: ['M3 6h18v12H3z', 'M3 7l9 6 9-6'],
  paperclip: ['M20 11l-8 8a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8'],
  gamepad: [
    'M6 8h12a4 4 0 0 1 4 4v2a3 3 0 0 1-5 2l-1-2H8l-1 2a3 3 0 0 1-5-2v-2a4 4 0 0 1 4-4z',
    'M8 10v4',
    'M6 12h4',
    'M16 11h.01',
    'M18 13h.01',
  ],
  mine: [
    'M12 8a5 5 0 1 0 .01 0z',
    'M12 3v2',
    'M12 19v2',
    'M3 13h2',
    'M19 13h2',
    'M6 7l1.5 1.5',
    'M18 7l-1.5 1.5',
  ],
  trophy: [
    'M7 4h10v5a5 5 0 0 1-10 0z',
    'M7 6H4v2a3 3 0 0 0 3 3',
    'M17 6h3v2a3 3 0 0 1-3 3',
    'M12 14v4',
    'M8 21h8',
  ],
  question: ['M9 9a3 3 0 1 1 4 2.8c-1 .5-1 1.2-1 2.2', 'M12 18h.01'],
  lightbulb: [
    'M9 18h6',
    'M10 21h4',
    'M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z',
  ],
  gear: [
    'M12 9a3 3 0 1 0 .01 0z',
    'M12 2v3',
    'M12 19v3',
    'M2 12h3',
    'M19 12h3',
    'M5 5l2 2',
    'M17 17l2 2',
    'M19 5l-2 2',
    'M7 17l-2 2',
  ],
  sliders: ['M4 7h10', 'M18 7h2', 'M4 17h2', 'M10 17h10', 'M16 5v4', 'M8 15v4'],
  bag: ['M5 8h14l-1 12H6z', 'M9 8V6a3 3 0 0 1 6 0v2'],
  tag: ['M3 12V4h8l10 10-8 8z', 'M7.5 8h.01'],
  coin: [
    'M12 3a9 9 0 1 0 .01 0z',
    'M12 7v10',
    'M9.5 9.5h4a1.5 1.5 0 0 1 0 3h-3a1.5 1.5 0 0 0 0 3h4',
  ],
  bell: ['M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z', 'M10 21h4'],
  user: ['M12 4a4 4 0 1 0 .01 0z', 'M4 21a8 8 0 0 1 16 0'],
  search: ['M10.5 4a6.5 6.5 0 1 0 .01 0z', 'M15.5 15.5L21 21'],
  compass: ['M12 3a9 9 0 1 0 .01 0z', 'M15.5 8.5l-2 5-5 2 2-5z'],
  book: ['M4 5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4z', 'M20 5h-6a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h6z'],
} as const;

type MotifName = keyof typeof MOTIF_PATHS;

/** Highest the desktop motifs may sit, in percent of the layer: under the header band. */
export const DESKTOP_MIN_Y = 30;

/**
 * Highest the PHONE motifs may sit, in percent of the layer: under the title band of a phone page (the title, its subtitle and a row
 * of filter pills take up to a quarter of the screen). Mi 9T reading of 1.11.2-alpha.4: an Agenda pin sat behind the page heading.
 */
export const PHONE_MIN_Y = 25;

/** One placed motif. Percentages of the layer; `rotate` in degrees. */
export interface MotifSlot {
  name: MotifName;
  desktop: { x: number; y: number; rotate: number };
  phone: { x: number; y: number; rotate: number };
}

/**
 * The five places, shared by every section so the layers weigh the same. Phone places 4 and 5 are unused.
 *
 * NO DESKTOP PLACE IS ABOVE `DESKTOP_MIN_Y` PERCENT, NO PHONE PLACE ABOVE `PHONE_MIN_Y`: the page title, its subtitle and the toolbar are
 * bare-ground text, and a pattern behind them reads as drawn over them (alpha 3 reading: the Agenda's
 * subtitle). Patterns live beside the body, where the cards are.
 */
const SLOTS = [
  { desktop: { x: 3, y: 40, rotate: -12 }, phone: { x: 80, y: 58, rotate: 10 } },
  { desktop: { x: 93, y: 32, rotate: 10 }, phone: { x: 2, y: 66, rotate: -8 } },
  { desktop: { x: 5, y: 63, rotate: 8 }, phone: { x: 78, y: 85, rotate: 14 } },
  { desktop: { x: 94, y: 56, rotate: -8 }, phone: { x: 0, y: 0, rotate: 0 } },
  { desktop: { x: 89, y: 88, rotate: 14 }, phone: { x: 0, y: 0, rotate: 0 } },
] as const;

const SECTION_MOTIFS: Record<BackdropSection, readonly MotifName[]> = {
  feed: ['megaphone', 'picture', 'heart', 'sparkle', 'send'],
  agenda: ['calendar', 'pin', 'ticket', 'hourglass', 'clock'],
  chat: ['bubble', 'smile', 'send', 'hash', 'heart'],
  communities: ['users', 'hash', 'flag', 'star', 'bubble'],
  mail: ['envelope', 'paperclip', 'send', 'clock', 'sparkle'],
  games: ['gamepad', 'flag', 'mine', 'star', 'trophy'],
  quiz: ['question', 'lightbulb', 'trophy', 'star', 'sparkle'],
  settings: ['gear', 'sliders', 'clock', 'sparkle', 'flag'],
  shop: ['bag', 'tag', 'coin', 'star', 'heart'],
  neutral: ['bell', 'user', 'search', 'compass', 'book'],
};

/** The five placed motifs of a section. */
export function motifsOf(section: BackdropSection): MotifSlot[] {
  return SECTION_MOTIFS[section].map((name, i) => ({ name, ...SLOTS[i] }));
}
