/**
 * How the referents' space words what the signed chain holds: an act of the journal, a phone's platform.
 */
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { fetchUserProfile, isDeletedAccountError } from '$lib/stores/user';
import { resolveUserDisplayName } from '$lib/utils/users/displayName';
import { VssError } from '../engine';
import { failureMessage } from '../wording';
import type { JournalAction, StrongAct, TeamView } from './native';
import { InDoubt } from './space.svelte';

/**
 * Why something did not work in the referents' space: an entry left in doubt, the refusals only this
 * side makes, then those every side shares ({@link failureMessage}).
 */
export function spaceFailure(e: unknown): string {
  // An entry left unsettled says why: a lost answer, or this phone refusing what was served after it.
  if (e instanceof InDoubt) {
    return e.cause instanceof VssError ? spaceFailure(e.cause) : m.vss_ref_in_doubt();
  }
  if (e instanceof VssError) {
    if (e.code === 'not-anchored') return m.vss_ref_not_anchored();
    if (e.code === 'not-the-scanned-chain') return m.vss_ref_not_scanned_chain();
    if (e.code === 'diverged') return m.vss_ref_diverged();
    if (e.code === 'keystore-unreadable') return m.vss_ref_keystore_unreadable();
    if (e.code === 'device-unsecured') return m.vss_ref_device_unsecured();
    if (e.code === 'stuck') return m.vss_ref_stuck();
    if (e.code === 'rekey-first') return m.vss_ref_rekey_first();
    if (e.code === 'key-absent' || e.code === 'device-mismatch') return m.vss_ref_key_lost();
    if (e.code === 'locked') return m.vss_ref_space_closed();
    if (e.code === 'pc-no-prf') return m.vss_pc_no_prf();
    if (e.code === 'pc-cancelled') return m.vss_pc_cancelled();
    if (e.code === 'pc-no-key') return m.vss_pc_no_key();
    if (e.code === 'pc-wrong-passkey') return m.vss_pc_wrong_passkey();
    if (e.code === 'pc-already-held') return m.vss_pc_already_held();
    if (e.code === 'pc-unverified') return m.vss_pc_unverified();
    // A referent's own act, voided by the rule the core named. The depositor's pages share
    // `failureMessage`, which keeps one message for every rule: a depositor is never "a referent".
    if (e.code === 'would-be-void') {
      Log.d('VSS', `a referent act would be void: ${e.reason ?? 'no rule named'}`);
      if (e.reason === 'author') return m.vss_error_void_author();
      if (e.reason === 'authority') return m.vss_error_void_authority();
      if (e.reason === 'proposal') return m.vss_error_void_proposal();
    }
  }
  return failureMessage(e);
}

/**
 * The profile name the server gives an account, or null. Only a HINT beside a name the referents sign:
 * an unknown account or a failed lookup leaves the start of the account to tell people apart.
 */
export async function serverName(account: string): Promise<string | null> {
  try {
    return await resolveUserDisplayName(account);
  } catch (e) {
    Log.d('VSS', 'no profile name for a referent', e);
    return null;
  }
}

/**
 * The accounts among `accounts` the server says are deleted. A deleted colleague stays in post in the
 * signed chain, and reports keep being sealed to their phones, until a referent removes them: the team
 * page says so. Only the server's word, and only ever a prompt to act, never an act.
 */
export async function deletedAccounts(accounts: readonly string[]): Promise<string[]> {
  const deleted: string[] = [];
  for (const account of accounts) {
    try {
      await fetchUserProfile(account);
    } catch (e) {
      if (isDeletedAccountError(e)) deleted.push(account);
      else Log.d('VSS', 'a referent account could not be looked up', e);
    }
  }
  return deleted;
}

/** The `web` platform byte: a PC, admitted by wire type 12 alone (`PLATFORM_WEB` in the core). */
export const PLATFORM_WEB = 3;

/** The platform byte of a device card (`PLATFORM_*` in `mls-core/src/vss/chain.rs`). */
export function platformName(platform: number): string {
  if (platform === 1) return m.vss_ref_platform_android();
  if (platform === 2) return m.vss_ref_platform_ios();
  if (platform === PLATFORM_WEB) return m.vss_ref_platform_web();
  return m.vss_ref_platform_other();
}

function strongText(act: StrongAct, nameOf: (account: string) => string): string {
  if (act.kind === 'add-device') {
    return m.vss_ref_act_add_device({
      name: nameOf(act.account),
      platform: platformName(act.platform),
    });
  }
  if (act.kind === 'remove-referents') {
    return m.vss_ref_act_remove({ names: act.accounts.map(nameOf).join(', ') });
  }
  return m.vss_ref_act_succeed({ name: nameOf(act.account) });
}

/**
 * One line of the journal: who did what.
 *
 * @param author the name of who signed, null when their phone was in post nowhere.
 */
export function journalLine(
  action: JournalAction,
  author: string | null,
  nameOf: (account: string) => string
): string {
  const who = author ?? m.vss_ref_act_nobody();
  switch (action.kind) {
    case 'genesis':
      return m.vss_ref_act_genesis({ who });
    case 'add-referent':
      return m.vss_ref_act_add_referent({ who, name: nameOf(action.account) });
    case 'confirm-referent':
      return m.vss_ref_act_confirm({ who, name: nameOf(action.account) });
    case 'add-own-device':
      return m.vss_ref_act_add_own({ who, platform: platformName(action.platform) });
    case 'add-own-web-device':
      return m.vss_ref_act_add_own_web({ who });
    case 'remove-own-device':
      return m.vss_ref_act_remove_own({ who });
    case 'leave':
      return m.vss_ref_act_leave({ who });
    case 'publish-form':
      return m.vss_ref_act_publish({ who });
    case 'propose':
      return m.vss_ref_act_propose({ who, act: strongText(action.act, nameOf) });
    case 'approve':
      return m.vss_ref_act_approve({ who });
    case 'withdraw-proposal':
      return m.vss_ref_act_withdraw({ who });
    case 'strong':
      return m.vss_ref_act_strong({ who, act: strongText(action.act, nameOf) });
  }
}

/** A PC in the team, told to everybody: one line a referent sees until a phone removes it. */
export interface WebDeviceNotice {
  /** The journal entry that admitted it. */
  seq: number;
  text: string;
}

/**
 * THE NUDGE OF A SINGLE-PHONE REFERENT (docs/wiki/protocols/vss-referent-pc.md, "Losing a device"): true when
 * the signed-in referent holds exactly ONE phone in the team. A PC never counts as a spare, since it cannot
 * govern and so cannot re-add a lost phone; only phones and tablets (any non-`web` platform) are counted.
 * A viewer who is not in post gets no nudge.
 */
export function singlePhoneNudge(view: TeamView): boolean {
  const mine = view.referents.find((r) => r.account === view.me.account);
  if (!mine) return false;
  return mine.devices.filter((d) => d.platform !== PLATFORM_WEB).length === 1;
}

/**
 * THE NOTICE OF A PC (docs/wiki/protocols/vss-referent-pc.md, safeguard 3): "X a ajouté un ordinateur", read
 * from the chain by every phone of the scheme, the referent's own other devices and every colleague's. One
 * line per PC STILL IN POST, so a device nobody recognises stays in view until a phone removes it, and a
 * PC that was removed, or an entry the chain judged void, says nothing.
 *
 * @param nameOf the name of an account; the author is the account that signed the admission.
 */
export function webDeviceNotices(
  view: TeamView,
  nameOf: (account: string) => string
): WebDeviceNotice[] {
  const inPost = new Set(view.referents.flatMap((r) => r.devices.map((d) => d.id)));
  const notices: WebDeviceNotice[] = [];
  for (const line of view.journal) {
    const { action } = line;
    if (line.void !== null || action?.kind !== 'add-own-web-device') continue;
    if (!inPost.has(action.device)) continue;
    const who = line.account ? nameOf(line.account) : m.vss_ref_act_nobody();
    notices.push({ seq: line.seq, text: m.vss_ref_web_notice({ who }) });
  }
  return notices;
}
