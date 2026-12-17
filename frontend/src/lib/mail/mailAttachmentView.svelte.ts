import { downloadDecryptedFile } from '$lib/utils/fileDownload';
import { Log } from '$lib/utils/Log';
import { attachmentFileName, attachmentViewKind, type AttachmentViewKind } from './mailFormat';

/**
 * OPENING AND SAVING A MAIL ATTACHMENT, ONE IMPLEMENTATION for the reader (`MailThread`) and the
 * composer (`MailCompose`): an attachment received, one being written and one of a reopened draft all
 * end in the same viewers (`MailAttachmentViewer`) and the same save path (`downloadDecryptedFile`:
 * the document picker where the platform offers it, Android's included, a toast with the outcome, an
 * error toast). Only WHERE THE BYTES COME FROM differs, and that stays with the caller.
 *
 * Never logs a file name (a name is the member's, or a stranger's).
 */

/** What the viewer shows: an object URL this class owns and revokes. */
export interface ViewedAttachment {
  url: string;
  fileName: string;
  kind: AttachmentViewKind;
}

export class AttachmentViewer {
  /** The attachment open in the in-app viewer, or `null`. */
  viewing = $state<ViewedAttachment | null>(null);

  /** Closes the viewer and revokes its object URL. */
  close = (): void => {
    if (this.viewing) URL.revokeObjectURL(this.viewing.url);
    this.viewing = null;
  };

  /**
   * Opens `blob` in the viewer its type has, or saves it when no viewer takes it. `rawName` is the
   * name as written (it is reduced to a safe basename for display and for the save).
   */
  async open(blob: Blob, rawName: string, contentType: string): Promise<void> {
    const kind = attachmentViewKind(contentType, rawName);
    if (!kind) {
      Log.i('MAIL-UI', 'attachment has no viewer, saving instead');
      await this.save(blob, rawName);
      return;
    }
    Log.i('MAIL-UI', `attachment open (${kind})`);
    this.close();
    this.viewing = {
      url: URL.createObjectURL(blob),
      fileName: attachmentFileName(rawName),
      kind,
    };
  }

  /** Saves `blob` through the one reporting path every download uses. */
  async save(blob: Blob, rawName: string): Promise<void> {
    Log.i('MAIL-UI', 'attachment save');
    await downloadDecryptedFile(blob, attachmentFileName(rawName));
  }
}

/** A typed blob of fetched or kept bytes. */
export function attachmentBlob(bytes: Uint8Array | Blob, contentType: string): Blob {
  if (bytes instanceof Blob)
    return bytes.type === contentType ? bytes : bytes.slice(0, bytes.size, contentType);
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType });
}
