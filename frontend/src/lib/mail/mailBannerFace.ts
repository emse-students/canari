import { invoke } from '@tauri-apps/api/core';
import { isIosTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';

/**
 * THE SENDER'S CANARI FACE ON AN iPHONE'S NEW-MAIL BANNER (D13,
 * docs/wiki/mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20).
 *
 * The notification plugin's `icon` is a bundled resource name, not a URL, so a face reaches an iOS
 * banner only as an ATTACHMENT: a local file the system takes and draws as a thumbnail (the plugin
 * documents `attachments` for iOS only - on the desktop the option is ignored, so no face is tried
 * there). The file is the one the page mirrored when it DREW that member
 * (`avatarMirror.ts`), copied by Rust to a file of its own because the system MOVES what it is given
 * (`mail_notice_face`). Nothing is asked of the network: a member whose face was never drawn on this
 * device has no attachment, and the banner is the plain one.
 *
 * Only a member the page ALREADY knows is passed here (`MailNotice.senderMember`, from answers the
 * Mail screen held): a banner never triggers the sender lookup.
 */

/** One attachment, in the plugin's own shape. */
export interface BannerAttachment {
  id: string;
  url: string;
}

/**
 * The attachment that carries `memberId`'s face, or `undefined` for none: off iOS, with no member,
 * with no mirrored face (the usual case for a member never drawn here), or when Rust cannot make the
 * copy (said at warn). Never throws.
 */
export async function bannerFaceAttachments(
  memberId: string | undefined
): Promise<BannerAttachment[] | undefined> {
  if (!memberId || !isIosTauriRuntime()) return undefined;
  try {
    const url = await invoke<string | null>('mail_notice_face', { userId: memberId });
    if (!url) {
      Log.d('MAIL-FACE', 'no mirrored face for the banner - the plain banner');
      return undefined;
    }
    return [{ id: 'sender-face', url }];
  } catch (err) {
    Log.w('MAIL-FACE', `ERROR: the banner's face could not be prepared (${String(err)})`);
    return undefined;
  }
}
