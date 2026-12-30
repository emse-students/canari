import { describe, expect, it } from 'vitest';
import { applyEditToBody, mkTextEnvelope, parseEnvelope, serializeEnvelope } from './envelope';
import { parseLinkPreviewRef, type LinkPreviewRef } from './linkPreview/linkPreviewRef';

const PREVIEW: LinkPreviewRef = {
  url: 'https://example.com/a',
  title: 'A',
  description: 'B',
};

function body(env: ReturnType<typeof parseEnvelope>) {
  return env.kind === 'text' ? env : null;
}

describe("a text envelope carrying the sender's link preview", () => {
  it('survives serialisation', () => {
    const stored = serializeEnvelope(
      mkTextEnvelope('see https://example.com/a', undefined, false, PREVIEW)
    );
    expect(body(parseEnvelope(stored))?.linkPreview).toEqual(PREVIEW);
  });

  it('is absent from an envelope that never had one (an old message keeps the reader fetch)', () => {
    const stored = serializeEnvelope(mkTextEnvelope('see https://example.com/a'));
    expect(body(parseEnvelope(stored))?.linkPreview).toBeUndefined();
  });

  it('keeps the preview when an edit leaves the first link as it was', () => {
    const stored = serializeEnvelope(
      mkTextEnvelope('see https://example.com/a', undefined, false, PREVIEW)
    );
    const edited = applyEditToBody(stored, 'look at https://example.com/a now');
    expect(body(parseEnvelope(edited))?.linkPreview).toEqual(PREVIEW);
  });

  it('becomes the bare marker when an edit moves to another link, never "absent" (which would fetch)', () => {
    const stored = serializeEnvelope(
      mkTextEnvelope('see https://example.com/a', undefined, false, PREVIEW)
    );
    const edited = applyEditToBody(stored, 'see https://other.example/b');
    expect(body(parseEnvelope(edited))?.linkPreview).toEqual({ url: 'https://other.example/b' });
  });

  it('is dropped when an edit removes the link', () => {
    const stored = serializeEnvelope(
      mkTextEnvelope('see https://example.com/a', undefined, false, PREVIEW)
    );
    const edited = applyEditToBody(stored, 'never mind');
    expect(body(parseEnvelope(edited))?.linkPreview).toBeUndefined();
  });

  it('does not invent a preview on an edit of a message that had none', () => {
    const stored = serializeEnvelope(mkTextEnvelope('see https://example.com/a'));
    const edited = applyEditToBody(stored, 'see https://example.com/b');
    expect(body(parseEnvelope(edited))?.linkPreview).toBeUndefined();
  });
});

describe('parseLinkPreviewRef', () => {
  it.each([null, 3, 'x', {}, { url: '' }, { url: 3 }])('refuses %j', (raw) => {
    expect(parseLinkPreviewRef(raw)).toBeUndefined();
  });

  it('drops an image missing its key and keeps the text', () => {
    expect(
      parseLinkPreviewRef({
        url: 'https://x.example',
        title: 'T',
        image: { mediaId: 'm', iv: 'aa' },
      })
    ).toEqual({ url: 'https://x.example', title: 'T' });
  });
});
