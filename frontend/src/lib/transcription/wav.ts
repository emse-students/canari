/** The canonical header length: the native side (`WAV_HEADER_BYTES` in the speech plugin) skips exactly this. */
export const WAV_HEADER_BYTES = 44;

/**
 * Encodes 16 kHz mono floats as the canonical 44 byte header plus 16 bit little endian PCM, the one
 * form the system recogniser's file source is fed (`tauri-plugin-speech` checks the header again and
 * refuses anything else). Samples outside -1..1 are clamped, never wrapped.
 */
export function encodeWav16(samples: Float32Array, sampleRate = 16_000): Uint8Array<ArrayBuffer> {
  console.debug('[transcription] encoding a wav', { samples: samples.length });
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      WAV_HEADER_BYTES + i * 2,
      Math.round(clamped * (clamped < 0 ? 0x8000 : 0x7fff)),
      true
    );
  }
  return out;
}
