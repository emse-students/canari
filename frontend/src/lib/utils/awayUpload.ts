/**
 * THE HAND-OFF OF AN UPLOAD TO THE PHONE WHEN THE APP IS LEFT (owner, 2027-01-01,
 * docs/wiki/services/media-streaming-upload.md). The webview may be frozen or killed the moment the
 * app leaves the screen; the Android shell has a worker that is not. The contract:
 *
 * - media-service stays the only authority on what is held (`GET` of the session);
 * - on leaving, the page seals every part the server does not hold yet and gives the bytes, the
 *   session's upload ticket and the ticketed address to the shell, then starts no new part;
 * - on return it cancels the shell's work and re-reads the session. A part in flight on both sides is
 *   the same bytes and replaces itself.
 *
 * The shell never completes a session: publishing stays with the page and the account's token.
 * Only Android has the shell side (`window.canariUpload`, a page bridge); elsewhere this is absent
 * and a send resumes on return, as before.
 */
import { toBase64 } from '$lib/utils/hex';

/** The Android shell's uploader, as the page bridge exposes it. */
export interface AwayUploadShell {
  /** Resolves `true` once the part is on disk; the page seals no other before it. */
  part(
    uploadId: string,
    index: number,
    baseUrl: string,
    ticket: string,
    base64: string
  ): Promise<boolean>;
  cancel(uploadId: string): void;
  /** Ends every upload the phone holds and deletes its parts. */
  cancelAll(): void;
}

/** Bumped by {@link eraseAwayUploads}: an upload begun before it hands nothing more to the phone. */
let erasures = 0;

/**
 * Ends every upload the phone holds, and deletes the parts: a sign-out or a device revoke must leave
 * no file of the account behind, nor a worker still sending it. Nothing where there is no shell.
 */
export function eraseAwayUploads(
  why: string,
  win: { canariUpload?: AwayUploadShell } | undefined = typeof window === 'undefined'
    ? undefined
    : (window as { canariUpload?: AwayUploadShell })
): void {
  erasures++;
  if (!win?.canariUpload) return;
  console.log(`[UPLOAD-AWAY] ${why}: the phone's uploads are ended and their parts deleted`);
  win.canariUpload.cancelAll();
}

/** What `uploadResumable` needs of the phone. */
export interface AwayUpload {
  /** Whether the app is off the screen right now. */
  isAway(): boolean;
  /** Calls `left` when the app leaves the screen and `back` when it returns; returns the stop. */
  watch(on: { left: () => void; back: () => void }): () => void;
  /** Gives one sealed part to the shell; resolves `false` when the shell did not keep it. */
  send(uploadId: string, index: number, ticket: string, bytes: Uint8Array): Promise<boolean>;
  /** Ends the shell's work for a session and deletes what it was given. */
  cancel(uploadId: string): void;
}

/**
 * The hand-off of this device, or `undefined` where no shell can carry an upload.
 *
 * @param ticketBaseUrl `.../api/media/upload/ticket/session`; resolved against the document here,
 *                      since the shell has no page to resolve it against.
 */
export function awayUpload(
  ticketBaseUrl: string,
  win: { canariUpload?: AwayUploadShell } | undefined = typeof window === 'undefined'
    ? undefined
    : (window as { canariUpload?: AwayUploadShell }),
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document
): AwayUpload | undefined {
  const shell = win?.canariUpload;
  if (!shell || !doc) return undefined;
  const isAway = () => doc.visibilityState === 'hidden';
  const absolute = () => new URL(ticketBaseUrl, doc.baseURI).href;
  const born = erasures;
  return {
    isAway,
    watch({ left, back }) {
      const onChange = () => (isAway() ? left() : back());
      doc.addEventListener('visibilitychange', onChange);
      return () => doc.removeEventListener('visibilitychange', onChange);
    },
    send: async (uploadId, index, ticket, bytes) =>
      born === erasures && shell.part(uploadId, index, absolute(), ticket, toBase64(bytes)),
    cancel: (uploadId) => shell.cancel(uploadId),
  };
}
