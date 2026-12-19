/**
 * ONE ICON BUTTON IS THE SAME SIZE AS THE NEXT ONE, OR THIS FAILS.
 *
 * Measured on ONE screen of `/chat` at 1280px on 2026-09-09: 163 icon-only buttons visible at
 * once, in FOUR sizes - the conversation header at 40px, the composer's paperclip and its send
 * button at 36px, "Nouvelle discussion" in the sidebar at 32px, "Repondre" on the message hover
 * strip at 28px. Four gaps of four pixels, side by side. Small enough that nobody chose them -
 * each button was written against the one neighbour its author had in mind - and large enough to
 * see where two surfaces touch. The user was shown that table and took the decision (*"Poser la
 * reference ET tout aligner maintenant"*): 28px for a control that appears on hover inside a dense
 * row, 38px for everything else, with a 44px touch form because 38 is under every platform's
 * target and the composer was already paying that difference by hand.
 *
 * NOTHING WOULD HAVE REPORTED THOSE FOUR SIZES. `bun run check` answers 0 errors, `oxlint` is
 * silent, and `utilityScale.test.ts` next door keeps arbitrary numbers off the CORNERS while
 * saying nothing about the box. This is the same instrument aimed at the box: a fifth size is a
 * distinction the design does not make, and it must fail rather than ship.
 *
 * THE CLAIM IS DELIBERATELY NARROW, AND IT IS A RULE RATHER THAN A LIST: an icon-only `<button>`
 * that DECLARES A BOX must declare it through `.ui-icon-button`. A button that declares no box is
 * left alone on purpose - the 12px pencil in a comment's meta row beside a text "Repondre", the
 * cross inside a co-owner chip, the avatar in the navbar, the clear-X inside a search field. Their
 * author gave them no box, a 44px one would blow their row apart, and a sweep that could not tell
 * the difference is what makes a codemod dangerous.
 *
 * WHAT THE EXCEPTIONS ARE FOR, and each is measured against a neighbour rather than against this
 * scale: a cross on a 64px thumbnail, the
 * camera badge on an avatar, the 48px community rail, a play button matched to the height of its
 * own bubble. Held BY FILE AND BY COUNT so the list cannot go stale in either direction - a new
 * unswept button in one of these files fails, and so does an entry whose buttons have gone.
 */
import { describe, it, expect } from 'vitest';
import { withoutComments } from './markupSources';
import { svelteSources } from './markupTree';
import { readSource, relativeTo } from '../../test/sourceTree';

const src = 'src';
const cssPath = `${src}/app.css`;

/**
 * Boxed icon buttons whose size is dictated by what they sit on, by file and exact count.
 *
 * A COUNT AND NOT A LINE NUMBER: lines move on every edit above them, counts move only when a
 * button is added or removed - which is exactly when someone should be asked to justify it again.
 */
const SIZED_BY_A_NEIGHBOUR: Record<string, { count: number; why: string }> = {
  'lib/components/forms/GridAxesTable.svelte': {
    count: 3,
    why: "the grip and the x inside a grid's column chip (the priced grid's and the choice grid's, one table since 2026-11-07), sized by the chip so fifteen columns still fit a table row (on a touch screen the x is widened by `tap-target` and the grip, which no drag reaches there, gives way to 44px arrow buttons); and a row's x, 32px wide in the phone's narrow label column so a word like Bordeaux fits beside it, its hit box widened to 44px by `tap-target`. A column's arrows take the same shape (44px tall, the column's width on a phone, `tap-target`) through `columnMoveButtonClass`, a constant this scan does not read",
  },
  'lib/components/forms/ProductGridQuestion.svelte': {
    count: 4,
    why: 'the - and + halves of a priced-grid stepper pill, each the full 44px height of the pill and a third of its width, so the pill reads as one control',
  },
  'lib/components/bookings/booker/PlanningList.svelte': {
    count: 1,
    why: 'the planning floating "+" (a 56px floating action button, larger than the 44px touch box, floating over the list)',
  },
  'routes/calendar/+page.svelte': {
    count: 1,
    why: 'the phone agenda\'s floating "+" (a 56px floating action button, larger than the 44px touch box, floating over the day list; it is the same shape as the planning one)',
  },
  'lib/components/reels/ReelEditor.svelte': {
    count: 1,
    why: 'the pill-background toggle of the text style bar, sized to sit in one row with the 36px font chips beside it',
  },
  'lib/components/pricing/CriterionEditor.svelte': {
    count: 2,
    why: 'the cross inside a value chip and the dashed "+" that closes the chip row, drawn at chip height so a group stays one line; the touch hit area is widened by `tap-target` instead',
  },
  'routes/admin/spaces/+page.svelte': {
    count: 1,
    why: 'the BDE star pinned to the corner of a grid cell it designates, on a pointer-only admin grid; a 28px box would cover the cell it belongs to',
  },
  'lib/components/messages/MessageBubbleToolbar.svelte': {
    count: 1,
    why: 'matched to the quick-reaction emoji buttons beside it',
  },
  'lib/components/messages/MessageMobileActions.svelte': {
    count: 2,
    why: 'the "+" matched to the emoji row of the mobile action sheet, and the action buttons that share one row equally (flex-1, 44px tall): seven of them must fit 320px, which seven fixed 44px boxes cannot',
  },
  'lib/components/messages/VoiceMessagePlayer.svelte': {
    count: 2,
    why: 'matched to the height of its own bubble and to the speed pill',
  },
  'lib/components/shared/PermissionGrid.svelte': { count: 1, why: 'a cell of a grid' },
  'lib/components/reels/ReelCapture.svelte': {
    count: 1,
    why: 'the gallery tile left of the shutter: a framed square on the camera picture, as a camera app draws its last-photo tile',
  },
  'lib/components/reels/ReelShutter.svelte': {
    count: 1,
    why: 'the 80px shutter and its ring, the one target of the capture screen',
  },
  'lib/components/sidebar/Sidebar.svelte': { count: 2, why: 'the 48px community rail tiles' },
  'routes/profile/(me)/+page.svelte': { count: 1, why: 'the camera badge pinned to the avatar' },
  'lib/components/posts/MediaThumbRemoveButton.svelte': {
    count: 1,
    why: 'the cross overlaying a media thumbnail in a composer',
  },
  'lib/components/posts/CommentComposer.svelte': {
    count: 2,
    why: 'the 16px crosses overlaying the image and GIF previews (widened by `tap-target`)',
  },
  'lib/components/chat/ConversationMediaPanel.svelte': {
    count: 3,
    why: 'a 28px cross overlaying a media tile, and two padded glyph buttons of the panel header (p-3, a 44px box by padding): the header pair is owed the shared class by the chat drain (docs/wiki/backlog.d/ui-raw-controls-drain-to-zero.md)',
  },
  'lib/components/mail/MailCompose.svelte': {
    count: 1,
    why: 'a 24px pill chip with an enlarged hit area, as the thread chip beside it',
  },
  'lib/components/mail/MailThread.svelte': {
    count: 1,
    why: 'a 24px pill chip with an enlarged hit area, as the compose chip',
  },
  'lib/components/mail/MailRecipientField.svelte': {
    count: 1,
    why: 'the cross inside a recipient chip, sized by the chip',
  },
  'lib/components/mail/MailRow.svelte': {
    count: 1,
    why: 'the star of a row, sized by the row (p-1); owed the shared class by the mail drain (docs/wiki/backlog.d/ui-raw-controls-drain-to-zero.md)',
  },
  'lib/components/settings/MinesweeperModal.svelte': {
    count: 1,
    why: 'the hint button, sized to the minesweeper toolbar chip it sits in',
  },
};

/** Classes that declare a box in `app.css` under their own name. */
const BOXED_CLASSES = [
  'chat-composer-icon-button',
  'chat-composer-send-button',
  'chat-search-action',
];

const ALL_FILES = svelteSources(`${src}/lib`, `${src}/routes`);

/** A `<button>` (or a `<Button variant="bare">`, its drained form) opening tag with the span of its body. */
interface ButtonTag {
  line: number;
  attrs: string;
  body: string;
}

/**
 * Every `<button ...>...</button>` in a source file.
 *
 * BRACE-AWARE, AND THAT IS NOT A DETAIL: `onclick={() => save()}` contains a `>`, so a scanner
 * that stops at the first one cuts the opening tag in half and reads the rest of the attributes
 * as body. A first draft of this reader did, and undercounted the tree by two thirds.
 */
function buttonsIn(source: string): ButtonTag[] {
  const found: ButtonTag[] = [];
  const open = /<(?:button|Button)\b/g;
  let m: RegExpExecArray | null;
  while ((m = open.exec(source))) {
    let i = m.index + m[0].length;
    let quote: string | null = null;
    let brace = 0;
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '{') brace++;
      else if (c === '}') brace--;
      else if (c === '>' && brace === 0) break;
    }
    const attrs = source.slice(m.index, i);
    if (attrs.trimEnd().endsWith('/')) continue;
    // A boxed `ui/Button` takes its box from `.ui-control` (`icon`); only `bare` has none, so only a
    // `bare` Button is a hand-sized icon button, exactly as the raw `<button>` it replaced was.
    if (attrs.startsWith('<Button') && !/\bvariant="bare"/.test(attrs)) continue;

    let depth = 1;
    const tag = /<\/?(?:button|Button)\b/g;
    tag.lastIndex = i + 1;
    let t: RegExpExecArray | null;
    let close = -1;
    while ((t = tag.exec(source))) {
      depth += source[t.index + 1] === '/' ? -1 : 1;
      if (depth === 0) {
        close = t.index;
        break;
      }
    }
    if (close === -1) continue;
    found.push({
      line: source.slice(0, m.index).split('\n').length,
      attrs,
      body: source.slice(i + 1, close),
    });
  }
  return found;
}

/**
 * Is this body an icon and nothing a reader would read?
 *
 * Icons become a marker rather than disappearing, so "was there an icon at all" and "is anything
 * else left" stay two separate questions - a `<button>` holding only text must not qualify.
 */
/**
 * A SENTINEL NO MARKUP CAN CONTAIN, spelled so a reader can see it. It must not be the empty
 * string: replacing an icon with '' deletes it, and then "was there an icon" is answered by
 * counting characters, so a body of pure whitespace reads as an icon.
 */
const MARK = '@@ICON@@';
function isIconOnly(body: string): boolean {
  let s = body;
  s = withoutComments(s);
  // `EmojiText` is TEXT - an emoji a reader reads, drawn as Noto's picture - never an icon. Before
  // 2026-09-25 those buttons held `{emoji}` and read as text here; wrapping it in a component must
  // not turn a reaction button into an icon button (docs/wiki/frontend/emoji.md).
  s = s.replace(/<EmojiText\b[^>]*\/>/g, 'text');
  s = s.replace(/<svg\b[\s\S]*?<\/svg>/g, MARK);
  s = s.replace(/<[A-Z][\w.]*\b[^>]*\/>/g, MARK);
  s = s.replace(/<span\b[^>]*sr-only[^>]*>[\s\S]*?<\/span>/g, '');
  s = s.replace(/<\/?(span|div|slot)\b[^>]*>/g, '');
  s = s.replace(/\{#if[^}]*\}|\{:else[^}]*\}|\{\/if\}|\{#key[^}]*\}|\{\/key\}/g, '');
  const icons = s.split(MARK).length - 1;
  return icons >= 1 && s.split(MARK).join('').trim() === '';
}

const withoutVariant = (token: string): string => token.replace(/^(?:[a-z0-9-]+:)+/, '');
const SYMMETRIC_PADDING = /^p-[\d.]+$/;
const EXPLICIT_BOX = /^(?:h|w|size)-[\d.]+$/;
const ASYMMETRIC_PADDING = /^p[xytblrse]-/;

interface Site {
  file: string;
  line: number;
  classes: string;
  tokens: string[];
}

/** Every icon-only button in the tree, with its class tokens. */
const ICON_BUTTONS: Site[] = ALL_FILES.flatMap(({ path: full, text: source }) => {
  const file = relativeTo(full, src);
  return (
    buttonsIn(source)
      // A SWITCH IS NOT AN ICON BUTTON. Its box is the track the thumb slides in, sized with every
      // other switch; a spinner shown in it while the toggle saves made one read as icon-only.
      .filter((b) => !/\brole="switch"/.test(b.attrs))
      .filter((b) => isIconOnly(b.body))
      .map((b) => {
        const cm = /\bclass="([^"]*)"/.exec(b.attrs);
        const classes = cm ? cm[1] : '';
        return { file, line: b.line, classes, tokens: classes.split(/\s+/).filter(Boolean) };
      })
  );
});

const onTheClass = (s: Site): boolean => s.tokens.includes('ui-icon-button');
const declaresABox = (s: Site): boolean =>
  s.tokens.some(
    (t) =>
      BOXED_CLASSES.includes(t) ||
      SYMMETRIC_PADDING.test(withoutVariant(t)) ||
      EXPLICIT_BOX.test(withoutVariant(t))
  );

/**
 * Every rule whose selector names `.ui-icon-button` and declares a width, with the `@media`
 * condition it sits in ('' for none). `@layer` and `@supports` are transparent; only `@media`
 * conditions are kept, joined when nested.
 */
function iconButtonWidths(css: string): { selector: string; width: string; media: string }[] {
  const found: { selector: string; width: string; media: string }[] = [];
  const stack: string[] = [];
  let prelude = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') {
      const head = prelude.trim();
      const close = css.indexOf('}', i);
      const nextOpen = css.indexOf('{', i + 1);
      const isBlock = head.startsWith('@') || (nextOpen !== -1 && nextOpen < close);
      if (isBlock) {
        stack.push(head.startsWith('@media') ? head.replace(/^@media\s*/, '') : '');
      } else {
        const width = /(?:^|;|\s)width:\s*([\d.]+rem)/.exec(css.slice(i + 1, close))?.[1];
        if (width && /\.ui-icon-button/.test(head)) {
          for (const selector of head.split(',').map((x) => x.trim())) {
            if (selector.includes('.ui-icon-button')) {
              found.push({ selector, width, media: stack.filter(Boolean).join(' and ') });
            }
          }
        }
        i = close;
      }
      prelude = '';
    } else if (c === '}') {
      stack.pop();
      prelude = '';
    } else if (c === ';' && !prelude.trim().startsWith('@')) {
      prelude = '';
    } else {
      prelude += c;
    }
  }
  return found;
}

describe('the icon-button box', () => {
  it('finds the population at all, so a silent reader failure cannot pass as a clean tree', () => {
    // Not an assertion about the exact number - it moves with every feature. It asserts the READER
    // still works: a regex that quietly matches nothing reports a perfectly aligned tree.
    expect(ICON_BUTTONS.length).toBeGreaterThan(120);
  });

  it('declares exactly two sizes, and a 44px touch form of the larger one', () => {
    // COMMENTS OUT FIRST. The block above `.ui-icon-button` explains the 2.25rem the composer used
    // to declare, and a rule about declared widths that counts the ones in its own explanation is
    // measuring prose - it reported a fifth size that did not exist until this line was added.
    const css = withoutComments(readSource(cssPath));
    const rules = iconButtonWidths(css);

    expect(rules.length, 'no .ui-icon-button rule declares a width - the class was gutted').toBe(4);
    // 2.75rem (44px touch), 2.375rem (38px pointer), 1.75rem (28px hover strip), and the chat
    // composer's 2.5rem (40px) on a phone. Any other value is the size the design does not make.
    expect(new Set(rules.map((r) => r.width))).toEqual(
      new Set(['2.75rem', '2.375rem', '1.75rem', '2.5rem'])
    );
  });

  it('keeps the 44px touch floor wherever a touch screen can be wider than a phone', () => {
    // THE RULE, NOT A LIST OF VALUES (review of #3490, S4). The 44px box is the unconditioned one; a
    // smaller box is legal only where no touch screen of 768px and up can meet it:
    // - under a POINTER (`pointer: fine`), or the hover strip's `--sm`, which only a pointer shows;
    // - the owner's ONE phone exception (2026-11-13, design-reference.md): the chat composer's 40px
    //   row, Messenger's pitch, and only below 768px - a touch tablet keeps 44px.
    const css = withoutComments(readSource(cssPath));
    for (const rule of iconButtonWidths(css)) {
      const where = `${rule.selector} { width: ${rule.width} } in @media ${rule.media || '(none)'}`;
      if (rule.width === '2.75rem') {
        expect(rule.media, where).toBe('');
        continue;
      }
      const underPointer = /pointer:\s*fine/.test(rule.media);
      const hoverStrip = rule.selector === '.ui-icon-button--sm';
      const phoneComposer =
        rule.selector === '.chat-composer-panel .ui-icon-button' &&
        /^\(max-width:\s*767px\)$/.test(rule.media);
      expect(underPointer || hoverStrip || phoneComposer, where).toBe(true);
    }
  });

  it('has no icon button declaring a box of its own outside the ones measured against a neighbour', () => {
    const offenders = ICON_BUTTONS.filter((s) => !onTheClass(s) && declaresABox(s));

    const byFile = new Map<string, Site[]>();
    for (const s of offenders) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s]);

    const unexplained: string[] = [];
    for (const [file, sites] of byFile) {
      const allowed = SIZED_BY_A_NEIGHBOUR[file];
      if (!allowed) {
        unexplained.push(
          `${file}: ${sites.length} icon button(s) sizing themselves - lines ${sites.map((s) => s.line).join(', ')}`
        );
      } else if (allowed.count !== sites.length) {
        unexplained.push(
          `${file}: ${sites.length} sizing themselves, ${allowed.count} are explained (${allowed.why}) - lines ${sites.map((s) => s.line).join(', ')}`
        );
      }
    }

    expect(
      unexplained,
      'An icon-only button that declares a box must declare it with `ui-icon-button` (44px touch, ' +
        '38px pointer) or `ui-icon-button ui-icon-button--sm` (28px, pointer-only rows). If its ' +
        'size is really dictated by what it sits on - a thumbnail, an avatar, a grid cell - add it ' +
        'to SIZED_BY_A_NEIGHBOUR above with the reason.\n' +
        unexplained.join('\n')
    ).toEqual([]);
  });

  it('keeps every exception honest - an entry whose buttons are gone is a stale claim', () => {
    const boxedOffFile = new Set(
      ICON_BUTTONS.filter((s) => !onTheClass(s) && declaresABox(s)).map((s) => s.file)
    );
    const stale = Object.keys(SIZED_BY_A_NEIGHBOUR).filter((f) => !boxedOffFile.has(f));

    expect(
      stale,
      'These files no longer contain a self-sizing icon button, so their exception says nothing. ' +
        'Delete the entry.\n' +
        stale.join('\n')
    ).toEqual([]);
  });

  it('never lets a call site re-declare the box it just took from the class', () => {
    const offenders = ICON_BUTTONS.filter(
      (s) =>
        onTheClass(s) &&
        s.tokens.some(
          (t) =>
            SYMMETRIC_PADDING.test(withoutVariant(t)) ||
            EXPLICIT_BOX.test(withoutVariant(t)) ||
            ASYMMETRIC_PADDING.test(withoutVariant(t))
        )
    );

    expect(
      offenders.map((s) => `${s.file}:${s.line}  ${s.classes}`),
      'A padding or a size beside `ui-icon-button` is a fifth box wearing the class name. Remove it.'
    ).toEqual([]);
  });
});
