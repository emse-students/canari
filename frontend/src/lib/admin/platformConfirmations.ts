/**
 * THE ONE SENTENCE A RISKY PLATFORM CHANGE MUST ANSWER BEFORE IT IS SAVED (owner, 2026-12-23): the
 * consequence, in plain words, asked only for the changes that lock people out or cut a
 * running feature. Everything else saves at once - the settings journal is the way back.
 */
import { m } from '$lib/paraglide/messages';
import { RETENTION_ADMIN_SETTINGS } from '$lib/legal/retention';
import { compareClientVersions, type PlatformConfig } from '$lib/admin/platformConfig';
import { Log } from '$lib/utils/Log';

/** What the dialog says, or `null` when the change is not one that asks. */
export function platformConfirmation(
  changed: Partial<PlatformConfig>,
  snapshot: PlatformConfig
): string | null {
  const sentences: string[] = [];
  if (changed.maintenanceEnabled === true) sentences.push(m.admin_platform_confirm_maintenance());
  if (changed.minClientVersion !== undefined) {
    // An unparsable version cannot be proven a lowering, so it asks like a raise.
    const order = compareClientVersions(changed.minClientVersion, snapshot.minClientVersion);
    if (order === null || order > 0) sentences.push(m.admin_platform_confirm_min_version());
  }
  if (changed.paymentProvider === 'disabled') sentences.push(m.admin_platform_confirm_payments());
  if (changed.callsMode === 'off') sentences.push(m.admin_platform_confirm_calls());
  if (changed.livesMode === 'off') sentences.push(m.admin_platform_confirm_lives());
  if (changed.groupCallsMode === 'off') sentences.push(m.admin_platform_confirm_group_calls());
  if (changed.liveReplaysMode === 'off') sentences.push(m.admin_platform_confirm_live_replays());
  if (changed.mailMode === 'off') sentences.push(m.admin_platform_confirm_mail());
  const shortened = RETENTION_ADMIN_SETTINGS.some(({ key }) => {
    const next = changed[key];
    return next !== undefined && next < snapshot[key];
  });
  if (shortened) sentences.push(m.admin_platform_confirm_retention());
  Log.d(`admin.platform.confirmation sentences=${sentences.length}`);
  return sentences.length > 0 ? sentences.join(' ') : null;
}
