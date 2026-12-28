import { Log } from '$lib/utils/Log';
import { swallowed } from '$lib/utils/swallowed';
import {
  authenticate,
  type AuthOptions,
  BiometryType,
  checkStatus,
  type Status,
} from '@tauri-apps/plugin-biometric';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { m } from '$lib/paraglide/messages';
import { DELETE_DEVICE_KEY_COMMAND, keystoreCommand } from './keystoreCommands';
import { forgetPromptedBiometricUnlock } from './biometricCadence';

/**
 * Flag persisted in localStorage (and mirrored to Tauri native store) that
 * indicates the user opted into biometric unlock.  The actual device key is
 * stored in the platform keystore during the normal PIN login flow
 * (`store_push_context` → `store_guarded`) - no separate keystore write is
 * needed at enrollment time.
 */
const CONFIG_FLAG_KEY = 'canari_biometric_configured';
const NATIVE_FLAG_KEY = 'biometricConfigured';

/**
 * Result of a biometric enrollment attempt.
 *
 * - `enrolled: true` means biometric unlock was enabled successfully.
 * - `enrolled: false, noBiometric: true` means the device has biometric
 *   hardware but no fingerprint / Face ID is enrolled in the OS settings.
 */
export type BiometricEnrollResult = { enrolled: true } | { enrolled: false; noBiometric: true };

/**
 * Localized chrome shared by the enable and disable system prompts.
 *
 * `cancelTitle` has no localized default - the plugin falls back to a literal "Cancel" - and it is
 * OS-level UI, so an untranslated value is visible however well the surrounding sheet is localized.
 *
 * No `subtitle`: Android stacks title, subtitle and description above its own "touch the sensor"
 * hint, which put four lines on screen saying the same thing three ways. The title names the
 * action and `reason` (the description on Android, the whole prompt on iOS) asks for the
 * confirmation - a subtitle between them had nothing left to add.
 */
function biometricPromptOptions(): AuthOptions {
  return {
    cancelTitle: m.common_cancel_button(),
  };
}

/** Localized text for the biometric sheet the keystore plugin raises when it reads the device key. */
export interface KeystorePromptText {
  title: string;
  subtitle: string;
  cancelTitle: string;
  reason: string;
}

/**
 * Text for the unlock sheet raised by the KEYSTORE plugin, not the biometric one.
 *
 * Two different plugins own two different prompts. This one appears when `initialiser_mls` runs in
 * biometric mode and the native side reads `mls_device_key_{userId}_{deviceId}` back, so its
 * strings have to travel down the IPC chain: the plugin executes in a native process that has no
 * access to this catalogue and no way to know the active locale. Omitting a field is not neutral -
 * the native side then falls back to its own French literal.
 *
 * `title`/`subtitle` are consumed by Android's `BiometricPrompt`, `reason` by iOS `LAContext`;
 * `cancelTitle` is used by both.
 */
export function keystoreUnlockPrompt(): KeystorePromptText {
  return {
    title: m.auth_keystore_prompt_unlock_title(),
    subtitle: m.auth_biometric_desc(),
    cancelTitle: m.common_cancel_button(),
    reason: m.auth_keystore_prompt_unlock_reason(),
  };
}

export class BiometricService {
  /**
   * Marks biometric unlock as configured.  The device key is already stored in
   * the platform keystore by `store_push_context` during the PIN login flow -
   * no additional keystore write is performed here.
   *
   * @returns A {@link BiometricEnrollResult} describing the outcome.
   */
  static async enableBiometric(): Promise<BiometricEnrollResult> {
    try {
      const status: Status = await checkStatus();
      if (!status.isAvailable || status.biometryType === BiometryType.None) {
        return { enrolled: false, noBiometric: true };
      }

      // Verify the fingerprint / face BEFORE writing the flags. On Android this raises a
      // BiometricPrompt; on iOS it raises Face ID / Touch ID via LAContext.evaluatePolicy().
      // If the user cancels or fails, the promise rejects and the catch below handles it.
      await authenticate(m.auth_biometric_desc(), {
        ...biometricPromptOptions(),
        title: m.auth_biometric_prompt_enable_title(),
      });

      localStorage.setItem(CONFIG_FLAG_KEY, 'true');
      if (isTauri()) {
        await invoke('set_native_flag', { key: NATIVE_FLAG_KEY, value: true }).catch(
          swallowed('BIOMETRIC', 'writing the native biometric flag')
        );
      }
      return { enrolled: true };
    } catch (e) {
      const errorMsg = String(e);
      if (errorMsg.includes('At least one biometric must be enrolled')) {
        console.warn(
          'Hardware biometric present, but no fingerprint or Face ID is enrolled on this device.'
        );
        return { enrolled: false, noBiometric: true };
      }
      console.error('Failed to enable biometrics:', e);
      throw e;
    }
  }

  /**
   * Raises the OS biometric sheet and resolves once the person is proven present; rejects on a
   * cancel or a failure. Used to pass the keypad held over a session opened for a call
   * (`stores/callAnswerUnlock.svelte.ts`): that session already holds its key, so the proof is the
   * whole of the unlock - the same presence the prompted keystore read asks, without a second read.
   */
  static async provePresence(): Promise<void> {
    await authenticate(m.auth_keystore_prompt_unlock_reason(), {
      ...biometricPromptOptions(),
      title: m.auth_keystore_prompt_unlock_title(),
    });
  }

  /**
   * Returns `true` when the user previously opted into biometric unlock.
   *
   * Does NOT verify that a key actually exists in the keystore - use
   * {@link isKeyPresent} for that check (e.g. to decide whether to show
   * the biometric button on the PIN modal).
   */
  static async isConfigured(): Promise<boolean> {
    if (localStorage.getItem(CONFIG_FLAG_KEY) === 'true') return true;
    if (isTauri()) {
      try {
        const flags = await invoke<Record<string, boolean>>('get_native_flags');
        if (flags[NATIVE_FLAG_KEY]) {
          localStorage.setItem(CONFIG_FLAG_KEY, 'true');
          return true;
        }
      } catch (error) {
        Log.d('biometric', 'native biometric flags unavailable - treated as not configured', error);
      }
    }
    return false;
  }

  /**
   * Returns `true` when the device has biometric hardware AND the user has
   * at least one fingerprint / face enrolled in the OS settings.
   */
  static async isAvailable(): Promise<boolean> {
    const isMobile = isTauriRuntime();
    if (!isMobile) return false;
    const status: Status = await checkStatus();
    return status.isAvailable && status.biometryType !== BiometryType.None;
  }

  /**
   * Lightweight check: does cipher data exist for the given alias?
   *
   * Never triggers a biometric prompt - Android reads SharedPreferences only, iOS matches
   * keychain attributes without decrypting. Safe to call before showing the biometric button,
   * and it gates whether the unlock flow offers biometrics at all: a false answer sends the
   * user to the PIN modal, so a broken call here silently disables the fingerprint.
   */
  static async isKeyPresent(alias: string): Promise<boolean> {
    if (!alias || !isTauri()) return false;
    try {
      const result = await invoke<{ present: boolean }>(keystoreCommand('hasKeyBytes'), {
        payload: { alias },
      });
      return result.present === true;
    } catch (e) {
      // Logged rather than swallowed: this failure used to be indistinguishable from a genuine
      // "no key here", which is how a wrong command name went unnoticed for three releases.
      console.warn('[BIOMETRIC] isKeyPresent failed - treating the key as absent:', e);
      return false;
    }
  }

  /**
   * Deletes the device key from the platform keystore and clears the "configured" flags, ASKING
   * NOTHING. The next PIN login re-derives the key and `store_push_context` puts it back.
   *
   * SEPARATE FROM `disable` ON PURPOSE, and the difference is who is holding the phone. `disable` is
   * the Settings toggle, where a biometric prompt is the point: the person turning the feature off
   * must be the owner. A WIPE is the opposite case - the device has been revoked by its owner, so
   * the person in front of the sensor may be whoever took it, and asking them for a fingerprint
   * before removing the key that decrypts the MLS state hands them a veto over their own lockout.
   * Measured on a Pixel 6a on 2026-08-28: the wipe called `disable`, the prompt raised
   * `BiometricActivity`, and cancelling it would have left key and flags intact.
   *
   * THROUGH THE AT-REST GUARD (`supprimer_cle_appareil`): an entry whose account still has a marker
   * is refused, so the factory wipe runs this after `clear_app_data` has removed every marker.
   *
   * @param alias - the exact keystore entry, `mls_device_key_<userId>_<deviceId>`. Without one this
   *   clears the flags only, which is why the wipe reconstructs every alias the device recorded.
   */
  static async forget(alias?: string): Promise<void> {
    if (alias && isTauri()) {
      await invoke(DELETE_DEVICE_KEY_COMMAND, { alias }).catch((e) => {
        console.warn('[BIOMETRIC] the keystore entry delete failed - it may survive:', e);
      });
    }
    localStorage.removeItem(CONFIG_FLAG_KEY);
    forgetPromptedBiometricUnlock();
    if (isTauri()) {
      // REMOVED, not set to `false`. Every reader treats an absent key and a `false` one alike, but
      // the device wipe runs this step LAST - after `clear_app_data` - so writing here re-creates
      // the `native_flags.json` the wipe had just deleted, and the criterion that reads the disk
      // then needs an exception for it.
      await invoke('remove_native_flag', { key: NATIVE_FLAG_KEY }).catch(
        swallowed('BIOMETRIC', 'removing the native biometric flag')
      );
    }
  }

  /**
   * Deletes ONE account's keystore entry, asking nothing, and leaves the "configured" flags alone.
   *
   * For an account DELETION: the flags are per install, and another account enrolled here still
   * unlocks with its own entry (`isKeyPresent` gates each alias). Unlike {@link forget}, a failure
   * is THROWN, so the wipe that called it reports the entry as surviving instead of a warn line.
   *
   * @param alias - the exact entry, `mls_device_key_<userId>_<deviceId>`
   */
  static async deleteKeyEntry(alias: string): Promise<void> {
    if (!isTauri()) return;
    await invoke(DELETE_DEVICE_KEY_COMMAND, { alias });
  }

  /**
   * Turns biometric unlock off from Settings: confirms the owner, then clears the flags. THE KEY
   * ENTRY IS NOT TOUCHED (2026-10-22): it is also what the background push reads, and on a phone
   * whose at-rest key is hardware-held it is the only copy of that key - a delete followed by a
   * re-store lost everything to a kill in between. With the flags cleared, the next launch asks
   * for the PIN; the entry stays as it was.
   *
   * The prompt is load-bearing here - if the user cancels, `authenticate()` throws and nothing
   * changes. A caller that must NOT be refusable wants `forget`.
   */
  static async disable(): Promise<void> {
    await authenticate(m.auth_biometric_desc(), {
      ...biometricPromptOptions(),
      title: m.auth_biometric_prompt_disable_title(),
    });
    await BiometricService.forget();
  }
}
