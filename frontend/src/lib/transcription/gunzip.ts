/**
 * Inflates a gzip file in memory. The TinyASR packs are stored gzipped in the kit (the bytes the
 * manifest pins are the upstream release's own), so the engine inflates them once per run, in the
 * worker, with the platform's own `DecompressionStream`: no library, no extra bytes in the bundle.
 */
export async function gunzipBytes(bytes: ArrayBuffer): Promise<Uint8Array> {
  console.debug('[transcription] gunzip', bytes.byteLength);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
