import { mkMediaEnvelope, serializeEnvelope } from '$lib/envelope';
import type { MessageReference } from '$lib/types';
import type { OutboxMediaPayload } from '$lib/db/types';

/**
 * The placeholder envelope a file's row is drawn with until its upload names the blob: the file's
 * description with an empty `mediaId`, key and iv. ONE implementation for the tap that draws a
 * fresh send and for the resume that draws a kept salon attachment again after a kill
 * (`resumeUnsentSalonSends`), so the two rows cannot differ.
 */
export function mediaPlaceholder(
  described: Omit<OutboxMediaPayload, 'fileBytes' | 'blob'>,
  reply: MessageReference | undefined
): string {
  const mime = described.mimeType;
  const type = mime.startsWith('image/')
    ? 'image'
    : mime.startsWith('video/')
      ? 'video'
      : mime.startsWith('audio/')
        ? 'audio'
        : 'file';
  return serializeEnvelope(
    mkMediaEnvelope(
      {
        type,
        mediaId: '',
        key: '',
        iv: '',
        mimeType: mime,
        size: described.size,
        fileName: described.fileName,
        width: described.width,
        height: described.height,
        ...(described.placeholder ? { placeholder: described.placeholder } : {}),
        ...(described.voiceNote ? { voiceNote: true } : {}),
        ...(described.durationMs ? { durationMs: described.durationMs } : {}),
      },
      described.caption,
      reply
    )
  );
}
