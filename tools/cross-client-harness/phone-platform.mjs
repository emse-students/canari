/**
 * WHICH PHONE PLATFORM A RUN DRIVES - `CANARI_PHONE=android` (the default) or `CANARI_PHONE=ios`.
 *
 * Pure, and its own module for one reason: `phone-any.mjs` decides with it BEFORE importing either
 * implementation, and the gated self-test must be able to ask the question without importing
 * `phone.mjs`, which reaches the gitignored `names.mjs`.
 *
 * AN UNKNOWN VALUE IS REFUSED, never read as the default. `CANARI_PHONE=iphone` silently driving the
 * Mi 9T would record an Android verdict under a run that believes it measured an iPhone.
 */

export const PLATFORMS = Object.freeze(['android', 'ios']);

/**
 * The platform named by `value` (normally `process.env.CANARI_PHONE`).
 *
 * @param {string | undefined} value unset or empty means `android`, the rig's historical phone
 * @returns {'android' | 'ios'}
 */
export function phonePlatform(value = process.env.CANARI_PHONE) {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '') return 'android';
  if (!PLATFORMS.includes(v)) {
    throw new Error(`CANARI_PHONE=${value} names no phone platform - use one of: ${PLATFORMS.join(', ')}`);
  }
  return v;
}

/** `I1`, `I2`, ... - the rig's spelling for "this client is the iOS app", beside `A*` for Android. */
export const isIosName = (name) => /^I\d+$/.test(name ?? '');

/**
 * `E1`, `E2` - the rig's spelling for an EMULATOR SEAT: an Android Virtual Device on the bench PC,
 * driven exactly like an `A*` phone (adb, the devtools forward, `pin.mjs`, `login.mjs`) but allowed
 * UI-only readings (README, "Emulator seats").
 */
export const isEmulatorName = (name) => /^E\d+$/.test(name ?? '');

/**
 * Which adb serial each emulator seat is. An emulator's serial is DETERMINISTIC (`emulator-<console
 * port>`, the port given with `-port` at boot), not a hardware id, so unlike `SERIAL_OF` for the
 * phones it is safe to write in this public repository and needs no entry in `names.mjs`.
 */
export const EMULATOR_SEATS = Object.freeze({ E1: 'emulator-5554', E2: 'emulator-5556' });

/**
 * Reads a `--device` spelling that may be an emulator's adb serial (`emulator-5554`) as its seat
 * name (`E1`). Anything else is returned unchanged, so every caller can pass its raw value.
 *
 * An unknown `emulator-NNNN` is returned unchanged too and fails later as "unknown device" with the
 * known names listed, rather than being guessed into a seat.
 */
export function seatName(spelt) {
  if (typeof spelt !== 'string') return spelt;
  return Object.keys(EMULATOR_SEATS).find((seat) => EMULATOR_SEATS[seat] === spelt) ?? spelt;
}
