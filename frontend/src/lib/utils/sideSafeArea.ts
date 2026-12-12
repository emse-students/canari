/**
 * THE SIDES' SAFE AREA, for the screens that turn (screen-orientation.md): in landscape the notch and
 * the rounded corners are on the LEFT or the RIGHT. `app.css` defines both variables from `env()` for a
 * browser; iOS (`canari_ios.mm`, after every turn) and Android (`MainActivity`, on every insets
 * change) publish the real values inline on `<html>`, so the variable is the one source everywhere.
 */

/** The left inset: the variable `app.css` defines and the native shells publish. */
export const SAFE_LEFT = 'var(--safe-area-inset-left, 0px)';
/** The right inset, the same way. */
export const SAFE_RIGHT = 'var(--safe-area-inset-right, 0px)';

/**
 * An inline `style` padding both sides by the safe area plus `extra` (a CSS length, `0px` by default),
 * for a row of controls laid across the screen's width.
 */
export function sideSafePadding(extra = '0px'): string {
  return `padding-left: calc(${SAFE_LEFT} + ${extra}); padding-right: calc(${SAFE_RIGHT} + ${extra});`;
}
