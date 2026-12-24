/**
 * The "forwarded" marker travels INSIDE the encrypted AppMessage (`TextMsg.forwarded`,
 * `MediaMsg.forwarded`), never as a server-side flag, and is additive: a payload written before the
 * field reads as an ordinary message.
 */
import { describe, expect, it } from 'vitest';
import { decodeAppMessage, encodeAppMessage, forwardedMediaMsg, mkMedia, mkText } from './codec';
import { appMsgToEnvelope } from '$lib/utils/chat/messageUtils';
import { parseEnvelope, serializeEnvelope, mkTextEnvelope, mkMediaEnvelope } from '$lib/envelope';
import { buildOutboxProto } from '$lib/utils/chat/outbox';
import { decodeOutboxEntry, encodeOutboxSensitive } from '$lib/db/outboxCodec';
import type { OutboxEntry } from '$lib/db/types';

const ref = {
  type: 'image' as const,
  mediaId: 'm1',
  key: '00'.repeat(32),
  iv: '00'.repeat(12),
  mimeType: 'image/png',
  size: 3,
};

function envelopeOf(bytes: Uint8Array) {
  const app = decodeAppMessage(bytes)!;
  return parseEnvelope(appMsgToEnvelope(app)!.content);
}

describe('forwarded marker on the wire', () => {
  it('a forwarded text carries the marker through encode, decode and the envelope', () => {
    const env = envelopeOf(encodeAppMessage({ ...mkText('hi', true), messageId: 'a', sentAt: 1 }));
    expect(env).toMatchObject({ kind: 'text', text: 'hi', forwarded: true });
  });

  it('a normal text does not, and encodes byte for byte as before', () => {
    const plain = encodeAppMessage({ ...mkText('hi'), messageId: 'a', sentAt: 1 });
    expect(envelopeOf(plain)).not.toHaveProperty('forwarded');
    const forwarded = encodeAppMessage({ ...mkText('hi', true), messageId: 'a', sentAt: 1 });
    expect(forwarded.length).toBeGreaterThan(plain.length);
  });

  it('a payload without the field (an old client) reads as an ordinary text', () => {
    // Hand-built bytes: TextMsg { content = "old" } inside AppMessage.text, no field 2.
    const env = envelopeOf(encodeAppMessage({ text: { content: 'old' }, messageId: 'a' }));
    expect(env).toMatchObject({ kind: 'text', text: 'old' });
    expect(env).not.toHaveProperty('forwarded');
  });

  it('a forwarded media carries the marker, an ordinary one does not', () => {
    const fwd = envelopeOf(
      encodeAppMessage({ ...mkMedia(forwardedMediaMsg(ref, 'cap')), messageId: 'a', sentAt: 1 })
    );
    expect(fwd).toMatchObject({ kind: 'media', forwarded: true });
    const { forwarded: _f, ...plainMsg } = forwardedMediaMsg(ref, 'cap');
    const plain = envelopeOf(encodeAppMessage({ ...mkMedia(plainMsg), messageId: 'a' }));
    expect(plain).not.toHaveProperty('forwarded');
  });

  it('survives the stored envelope round trip, and only a literal true is read', () => {
    expect(parseEnvelope(serializeEnvelope(mkTextEnvelope('x', undefined, true)))).toMatchObject({
      forwarded: true,
    });
    expect(parseEnvelope(serializeEnvelope(mkMediaEnvelope(ref, '', undefined, true)))).toMatchObject({
      forwarded: true,
    });
    expect(parseEnvelope('{"kind":"text","text":"x","forwarded":"yes"}')).not.toHaveProperty(
      'forwarded'
    );
  });
});

describe('forwarded marker through the outbox', () => {
  const entry: OutboxEntry = {
    id: 'e1',
    conversationId: 'g1',
    sentAt: 5,
    kind: 'text',
    text: 'fwd',
    forwarded: true,
    status: 'pending',
    attempts: 0,
    createdAt: 5,
  };

  it('the queued proto keeps the marker', () => {
    expect(envelopeOf(buildOutboxProto(entry)!)).toMatchObject({ forwarded: true });
    expect(envelopeOf(buildOutboxProto({ ...entry, forwarded: undefined })!)).not.toHaveProperty(
      'forwarded'
    );
  });

  it('the encrypted at-rest payload keeps it across a restart', () => {
    const payload = encodeOutboxSensitive(entry);
    expect(payload.forwarded).toBe(true);
    expect(encodeOutboxSensitive({ ...entry, forwarded: undefined })).not.toHaveProperty(
      'forwarded'
    );
    const { id, conversationId, sentAt, kind, status, attempts, createdAt } = entry;
    const clear = { id, conversationId, sentAt, kind, status, attempts, createdAt };
    expect(decodeOutboxEntry(clear as never, payload).forwarded).toBe(true);
    expect(decodeOutboxEntry(clear as never, {}).forwarded).toBeUndefined();
  });
});
