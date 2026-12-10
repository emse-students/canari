/**
 * The one class string every text-like form control wears.
 *
 * It exists because the forms admin had grown four hand-copied variants of it - two of them with a
 * different focus ring and one with a different toggle geometry - and a "visual pass" that only
 * fixed the copies would leave the next one free to drift again. `Input.svelte` and
 * `Select.svelte` both render exactly this, so a change to the control style is one edit.
 */

/**
 * NO FOCUS HIGHLIGHT ON A TEXT FIELD (owner, 2026-12-09: "le regard est deja dessus, pas besoin de le
 * souligner"): the caret is the signal, so a field looks the same focused or not. Only the INVALID
 * halo remains, and it is the same at rest and on focus. A guard test scans every text field for a
 * focus ring, border, shadow or fill.
 */
/** A red halo, identical at rest and on focus: a 1px red edge alone is too weak to read as an error. */
const EDGE_INVALID =
  'border-red-err shadow-[0_0_0_3px_color-mix(in_srgb,var(--red-err)_25%,transparent)]';

/** Everything that depends on neither validity nor density. */
const BASE =
  'ui-control text-text-main placeholder:text-text-muted/50 disabled:bg-cn-border/20 w-full ' +
  'bg-(--cn-surface) transition-colors outline-none disabled:opacity-50';

/**
 * A native `<select>` is not text entry: it has no caret, so without a ring keyboard focus would be
 * invisible. Only the keyboard ring (`focus-visible`) is added, never on a text field.
 */
const SELECT_FOCUS = 'focus-visible:ring-2 focus-visible:ring-accent';

/**
 * How much room the control takes.
 *
 * `compact` is a real variant rather than a padding override at the call site because three call
 * sites had already written `py-2 text-sm` after `controlClass()` and NONE of them worked: Tailwind
 * emits competing utilities in scale order, so the `py-3` and `text-base` inside this string were
 * always the later rule and always won. A size that loses silently is worse than no size, and a
 * dense grid of prices is the one place the default padding does not fit.
 */
export type ControlDensity = 'default' | 'compact';

const DENSITY: Record<ControlDensity, string> = {
  default: 'text-base',
  compact: 'ui-control--compact text-sm',
};

/**
 * The QUIET form: no box, no fill, no focus glow. For a line that lives inside a hairline-separated
 * form (the mail composer's "To / Subject" lines, as Gmail and Apple Mail draw them), where a
 * filled and glowing box per field reads as too much (owner, 2026-12-08). Geometry is
 * `.ui-control--quiet` in app.css; the caret is the only focus cue.
 */
const QUIET =
  'ui-control ui-control--quiet text-text-main placeholder:text-text-muted/60 w-full ' +
  'bg-transparent text-base outline-none';

/**
 * Returns the full class string for a text input or a select. An invalid field is never quiet.
 * `select` adds the keyboard focus ring a caret-less control needs (see `SELECT_FOCUS`).
 */
export function controlClass(
  invalid = false,
  density: ControlDensity = 'default',
  quiet = false,
  select = false
): string {
  if (quiet && !invalid) return QUIET;
  const base = select ? `${BASE} ${SELECT_FOCUS}` : BASE;
  return invalid ? `${base} ${DENSITY[density]} ${EDGE_INVALID}` : `${base} ${DENSITY[density]}`;
}

/** The label above a control. */
export const CONTROL_LABEL_CLASS = 'text-text-main mb-2 ml-1 block text-sm font-bold';

/** The hint below a control. */
export const CONTROL_HINT_CLASS = 'text-text-muted mt-1.5 ml-1 text-xs';
