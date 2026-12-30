/**
 * `TextMsg.link_preview` / `ReplyMsg.link_preview` (field 3): the sender's sealed preview must
 * round-trip, leave a message without one byte for byte as it was, and be IGNORED by a reader of
 * the schema before the field (which then fetches the card itself, softer and never broken).
 */
import { describe, expect, it } from 'vitest';
import protobuf from 'protobufjs';
import {
  decodeAppMessage,
  encodeAppMessage,
  linkPreviewFromProto,
  mkReply,
  mkText,
} from './codec';
import { appMsgToEnvelope } from '$lib/utils/chat/messageUtils';
import { parseEnvelope } from '$lib/envelope';
import type { LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';

const KEY = 'ab'.repeat(32);
const IV = 'cd'.repeat(12);

const PREVIEW: LinkPreviewRef = {
  url: 'https://example.com/article',
  title: 'An article',
  description: 'About a thing',
  siteName: 'Example',
  image: {
    type: 'image',
    mediaId: 'media-1',
    key: KEY,
    iv: IV,
    mimeType: 'image/webp',
    size: 1234,
    width: 640,
    height: 335,
  },
};

const OLD_SCHEMA = `
syntax = "proto3";
message TextMsg { string content = 1; bool forwarded = 2; }
message ReplyRef { string id = 1; string sender_id = 2; string preview = 3; }
message ReplyMsg { string content = 1; ReplyRef reply_to = 2; }
message AppMessage { oneof payload { TextMsg text = 1; ReplyMsg reply = 3; } string message_id = 100; }`;

describe('link preview on the wire', () => {
  it('round-trips a text with its sealed preview and cover key', () => {
    const bytes = encodeAppMessage({ ...mkText('see https://example.com/article', false, PREVIEW) });
    const back = linkPreviewFromProto(decodeAppMessage(bytes)!.text!.linkPreview);
    expect(back).toEqual(PREVIEW);
  });

  it('round-trips a reply, and the envelope a reader stores carries it', () => {
    const bytes = encodeAppMessage({
      ...mkReply('look https://example.com/article', { id: 'm1', senderId: 'u1', preview: 'x' }, PREVIEW),
      messageId: 'm2',
    });
    const env = appMsgToEnvelope(decodeAppMessage(bytes)!);
    expect(env).not.toBeNull();
    const stored = parseEnvelope(env!.content);
    expect(stored.kind === 'text' && stored.linkPreview).toEqual(PREVIEW);
  });

  it('keeps the "could not fetch" marker: a bare url is a preview decided, not an absent one', () => {
    const bytes = encodeAppMessage(mkText('https://example.com', false, { url: 'https://example.com' }));
    const back = linkPreviewFromProto(decodeAppMessage(bytes)!.text!.linkPreview);
    expect(back).toEqual({ url: 'https://example.com' });
  });

  it('writes nothing for a message with no preview: the bytes are those of a plain text', () => {
    expect([...encodeAppMessage(mkText('hello'))]).toEqual([
      ...encodeAppMessage({ text: { content: 'hello' } }),
    ]);
    expect(linkPreviewFromProto(decodeAppMessage(encodeAppMessage(mkText('hello')))!.text!.linkPreview)).toBeUndefined();
  });

  it('is ignored by a reader of the schema before the field, which reads the text unchanged', () => {
    const bytes = encodeAppMessage(mkText('see https://example.com/article', false, PREVIEW));
    const old = protobuf.parse(OLD_SCHEMA).root.lookupType('AppMessage');
    const decoded = old.toObject(old.decode(bytes)) as { text: { content: string } };
    expect(decoded.text.content).toBe('see https://example.com/article');
  });

  it('refuses a cover whose key is missing rather than drawing a broken image', () => {
    const back = linkPreviewFromProto({
      url: 'https://example.com',
      title: 'T',
      image: { mediaId: 'media-1' },
    });
    expect(back).toEqual({ url: 'https://example.com', title: 'T' });
  });
});
