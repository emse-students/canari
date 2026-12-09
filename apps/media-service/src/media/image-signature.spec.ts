import { publicImageFormatOf } from './image-signature';

describe('publicImageFormatOf', () => {
  it('recognises the three public formats by their signature', () => {
    expect(publicImageFormatOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('jpeg');
    expect(
      publicImageFormatOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))
    ).toBe('png');
    expect(
      publicImageFormatOf(
        Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])
      )
    ).toBe('webp');
  });

  it('says nothing for ciphertext, a short read or another RIFF file', () => {
    expect(publicImageFormatOf(Buffer.alloc(0))).toBeNull();
    expect(publicImageFormatOf(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(
      publicImageFormatOf(
        Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])
      )
    ).toBeNull();
    expect(publicImageFormatOf(Buffer.from('GIF89a......'))).toBeNull();
    // Arbitrary bytes (what an E2EE object starts with) are not a signature.
    expect(
      publicImageFormatOf(
        Buffer.from([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb])
      )
    ).toBeNull();
  });
});
