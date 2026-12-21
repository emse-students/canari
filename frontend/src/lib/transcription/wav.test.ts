import { describe, expect, it } from 'vitest';
import { encodeWav16, WAV_HEADER_BYTES } from './wav';

const text = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));

describe('encodeWav16', () => {
  it('writes the canonical header the native side checks: RIFF/WAVE, PCM, mono, 16 kHz, 16 bit', () => {
    const wav = encodeWav16(new Float32Array(10));
    const v = new DataView(wav.buffer);
    expect(text(wav, 0, 4)).toBe('RIFF');
    expect(text(wav, 8, 16)).toBe('WAVEfmt ');
    expect(text(wav, 36, 40)).toBe('data');
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(20);
    expect(v.getUint32(4, true)).toBe(36 + 20);
    expect(wav.length).toBe(WAV_HEADER_BYTES + 20);
  });

  it('converts samples to little endian 16 bit and clamps instead of wrapping', () => {
    const wav = encodeWav16(Float32Array.from([0, 1, -1, 2, -2, 0.5]));
    const v = new DataView(wav.buffer);
    const at = (i: number) => v.getInt16(WAV_HEADER_BYTES + i * 2, true);
    expect([at(0), at(1), at(2), at(3), at(4)]).toEqual([0, 32767, -32768, 32767, -32768]);
    expect(at(5)).toBe(16384);
  });

  it('encodes an empty note as a header alone', () => {
    expect(encodeWav16(new Float32Array(0)).length).toBe(WAV_HEADER_BYTES);
  });
});
