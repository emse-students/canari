import { createHash } from 'node:crypto';

/** SHA-256 of `bytes`, lowercase hex. */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The URL a `huggingface` source is fetched from: the PINNED revision, never a branch. */
export function huggingFaceUrl(source) {
  if (!/^[0-9a-f]{40}$/.test(source.rev)) {
    throw new Error(`${source.repo}: the revision must be a 40-digit commit, got "${source.rev}"`);
  }
  return `https://huggingface.co/${source.repo}/resolve/${source.rev}/${source.file}`;
}

/**
 * Refuses bytes that are not the manifest's: the size first (cheap, and a truncated download is
 * the likeliest fault), then the hash. Returns nothing; throws with the file named.
 */
export function verifyAgainstManifest(entry, bytes) {
  if (bytes.length !== entry.bytes) {
    throw new Error(`${entry.path}: ${bytes.length} bytes, the manifest pins ${entry.bytes}`);
  }
  const actual = sha256(bytes);
  if (actual !== entry.sha256) {
    throw new Error(`${entry.path}: sha256 ${actual}, the manifest pins ${entry.sha256}`);
  }
}
