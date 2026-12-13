/**
 * The guard in front of the system save dialog on Android.
 *
 * A microphone or camera permission granted "only this time" is revoked when the app leaves the
 * foreground, and Android ends the process with it. The save dialog (`ACTION_CREATE_DOCUMENT`) is
 * another activity, so opening it counts as leaving: the Download of a grid viewer died a minute
 * after the dialog opened (Mi 9T, 2026-11-30, `am_kill ... one-time permission revoked`).
 *
 * The OS's own fact decides (`oneTimePermissions` in the gallery plugin: the grant's
 * `FLAG_PERMISSION_ONE_TIME` bit), never a timer. When the grant is a one-time one the member is told
 * why and offered the system settings, where "Allow only while using the app" holds; the save dialog
 * does not open this time, and the member taps Download again once back. Mechanism:
 * docs/wiki/frontend/mobile.md.
 */

import { m } from '$lib/paraglide/messages';
import { showConfirm } from '$lib/stores/confirm.svelte';
import { oneTimePermissions, openAppSettings, type OneTimeReport } from '$lib/reels/gallery';

/** What the save does with the OS's report: open the dialog, or explain first. */
export type OneTimeDecision =
  | { action: 'proceed' }
  | { action: 'explain'; permissions: 'microphone' | 'camera' | 'both' };

/**
 * Pure: the decision for a report. Only a permission HELD as a one-time grant stops the save; an
 * unreadable flag is "no fact" and the save proceeds (the caller logs it at error level, so a
 * platform that hides the flag is seen, not passed as clean).
 */
export function decideOneTimeSave(report: OneTimeReport): OneTimeDecision {
  const microphone = report.held.includes('microphone');
  const camera = report.held.includes('camera');
  if (microphone && camera) return { action: 'explain', permissions: 'both' };
  if (microphone) return { action: 'explain', permissions: 'microphone' };
  if (camera) return { action: 'explain', permissions: 'camera' };
  return { action: 'proceed' };
}

/**
 * Whether the system save dialog may open now. `true` = open it; `false` = the member was told why
 * it must not, and the save stops (nothing is written, no error is shown).
 */
export async function mayOpenSaveDialog(): Promise<boolean> {
  console.debug('[download] checking for a one-time permission before the save dialog');
  let report: OneTimeReport;
  try {
    report = await oneTimePermissions();
  } catch (err) {
    // No fact is not a verdict: the save proceeds, and the failure is on the log.
    console.error('[download] one-time permissions not read, the save dialog opens anyway', err);
    return true;
  }
  if (report.unreadable.length > 0) {
    console.error(
      `[download] the one-time flag of [${report.unreadable}] is unreadable on this platform, the save dialog opens anyway`
    );
  }
  const decision = decideOneTimeSave(report);
  if (decision.action === 'proceed') {
    console.debug('[download] no one-time grant held, the save dialog opens');
    return true;
  }
  console.warn(
    `[download] ${decision.permissions} held as a one-time grant: the save dialog would end the process, explaining first`
  );
  const message =
    decision.permissions === 'both'
      ? m.download_one_time_both()
      : decision.permissions === 'microphone'
        ? m.download_one_time_microphone()
        : m.download_one_time_camera();
  const open = await showConfirm(message, {
    confirmLabel: m.reels_open_settings(),
    cancelLabel: m.common_cancel_button(),
  });
  if (!open) {
    console.debug('[download] one-time grant explained, the member declined the settings');
    return false;
  }
  try {
    await openAppSettings();
  } catch (err) {
    console.error('[download] the app settings did not open', err);
  }
  return false;
}
