/**
 * ONE SEND OF SEVERAL PHOTOS DECLARES ITS BATCH (owner, 2026-12-09): the id and the count ride in
 * `MediaMsg.batch_id` / `batch_count` (an old client skips them as unknown fields) and in the stored
 * envelope, on the outbox path AND the salon path (both encode through `buildMediaMessage`), and the
 * placeholder the row is drawn with before its upload carries the same pair so the stack forms at
 * the tap, not at delivery.
 */
import { describe, expect, it } from 'vitest';
import { buildMediaMessage } from './outbox';
import { mediaPlaceholder } from './mediaPlaceholder';
import { decodeAppMessage, mediaBatchFromProto } from '$lib/proto/codec';
import { parseEnvelope } from '$lib/envelope';

const ref = { mediaId: 'm1', key: '00'.repeat(32), iv: '00'.repeat(12) };

function build(extra: Record<string, unknown>) {
  return buildMediaMessage(
    { id: 'msg-1', sentAt: 1 },
    { kind: 'image', mimeType: 'image/jpeg', size: 10, fileName: 'a.jpg', ...extra } as never,
    ref as never
  );
}

describe('buildMediaMessage - the batch of a multi-media send', () => {
  it('is declared in the proto and in the envelope', () => {
    const { proto, content } = build({ batchId: 'send-1', batchCount: 3 });
    expect(mediaBatchFromProto(decodeAppMessage(proto)!.media!)).toEqual({
      batchId: 'send-1',
      batchCount: 3,
    });
    const envelope = parseEnvelope(content);
    expect(envelope.kind === 'media' && envelope.media.batchId).toBe('send-1');
    expect(envelope.kind === 'media' && envelope.media.batchCount).toBe(3);
  });

  it('is absent, byte for byte as before, for a media sent alone', () => {
    const { proto, content } = build({});
    expect(mediaBatchFromProto(decodeAppMessage(proto)!.media!)).toEqual({});
    expect(content).not.toContain('batchId');
  });
});

describe('mediaPlaceholder - the row drawn before the upload', () => {
  const described = { kind: 'image', mimeType: 'image/jpeg', size: 10, fileName: 'a.jpg' } as never;

  it('carries the batch so the stack forms at the tap', () => {
    const content = mediaPlaceholder(
      { ...(described as object), batchId: 'send-1', batchCount: 2 } as never,
      undefined
    );
    const envelope = parseEnvelope(content);
    expect(envelope.kind === 'media' && envelope.media.batchId).toBe('send-1');
  });

  it('carries none for a media sent alone', () => {
    expect(mediaPlaceholder(described, undefined)).not.toContain('batchId');
  });
});
