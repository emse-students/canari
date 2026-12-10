/**
 * `MediaMsg.batch_id` / `batch_count` (fields 19 and 20, owner 2026-12-09) must cross the version
 * boundary both ways: an OLD reader decodes a batched media unharmed and simply shows it alone, and a
 * new reader given an old message sees a media sent alone. Same shape as `codec.mediaLoudness.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import protobuf from 'protobufjs';
import { canari } from './canari.js';
import { mediaBatchFromProto, mediaBatchProtoField } from './codec';
import { mkMediaEnvelope, parseEnvelope, serializeEnvelope } from '$lib/envelope';
import type { MediaRef } from '$lib/media';

const OldMediaMsg = protobuf
  .parse(
    `syntax = "proto3";
message MediaMsg {
  int32  kind = 1;
  string media_id = 2;
  bytes  key = 3;
  bytes  iv = 4;
  string mime_type = 5;
  uint32 size = 6;
}`
  )
  .root.lookupType('MediaMsg');

const base = {
  kind: canari.MediaKind.MEDIA_KIND_IMAGE,
  mediaId: 'media-1',
  key: new Uint8Array(32).fill(7),
  iv: new Uint8Array(12).fill(9),
  mimeType: 'image/jpeg',
  size: 4096,
};

const batch = { batchId: 'send-1', batchCount: 4 };

describe('MediaMsg.batch', () => {
  it('round-trips through the current schema', () => {
    const bytes = canari.MediaMsg.encode({ ...base, ...mediaBatchProtoField(batch) }).finish();
    expect(mediaBatchFromProto(canari.MediaMsg.decode(bytes))).toEqual(batch);
  });

  it('an OLD reader decodes a batched message and keeps every field it knows', () => {
    const bytes = canari.MediaMsg.encode({ ...base, ...mediaBatchProtoField(batch) }).finish();
    const old = OldMediaMsg.toObject(OldMediaMsg.decode(bytes)) as Record<string, unknown>;
    expect(old.mediaId).toBe('media-1');
    expect(old.size).toBe(4096);
  });

  it('a media sent alone encodes byte for byte as before, and reads no batch', () => {
    const before = canari.MediaMsg.encode(base).finish();
    const now = canari.MediaMsg.encode({ ...base, ...mediaBatchProtoField(undefined) }).finish();
    expect(now).toEqual(before);
    expect(mediaBatchFromProto(canari.MediaMsg.decode(now))).toEqual({});
  });

  it('a half-declared batch is refused at the write and dropped at the read', () => {
    expect(mediaBatchProtoField({ batchId: 'x' })).toEqual({});
    expect(mediaBatchProtoField({ batchId: 'x', batchCount: 1 })).toEqual({});
    const crafted = canari.MediaMsg.encode({ ...base, batchId: 'x', batchCount: 1 }).finish();
    expect(mediaBatchFromProto(canari.MediaMsg.decode(crafted))).toEqual({});
  });

  it('survives the stored envelope (JSON) a conversation row is drawn from', () => {
    const ref: MediaRef = {
      type: 'image',
      mediaId: 'media-1',
      key: 'ab',
      iv: 'cd',
      mimeType: 'image/jpeg',
      size: 4096,
      ...batch,
    };
    const parsed = parseEnvelope(serializeEnvelope(mkMediaEnvelope(ref)));
    expect(parsed.kind === 'media' && parsed.media.batchId).toBe('send-1');
    expect(parsed.kind === 'media' && parsed.media.batchCount).toBe(4);
  });

  it('a stored envelope with a half batch reads as a media sent alone', () => {
    const json = JSON.stringify({
      kind: 'media',
      media: { type: 'image', mediaId: 'm', key: 'k', iv: 'i', mimeType: 'image/png', size: 1, batchId: 'x' },
    });
    const parsed = parseEnvelope(json);
    expect(parsed.kind === 'media' && parsed.media.batchId).toBeUndefined();
  });
});
