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

/** The URL a `github` source is fetched from: the PINNED commit, never a branch. */
export function githubRawUrl(source) {
  if (!/^[0-9a-f]{40}$/.test(source.rev)) {
    throw new Error(`${source.repo}: the revision must be a 40-digit commit, got "${source.rev}"`);
  }
  return `https://raw.githubusercontent.com/${source.repo}/${source.rev}/${source.file}`;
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

/**
 * Every file and directory of the kit carries this modification time, and every file this mode. A
 * Docker COPY layer is a tar of the context WITH its mtimes: fresh ones make a new layer digest on
 * every release, so a 266 MB layer that never changes would be pushed to the registry and pulled by
 * every estate again each time. 2000-01-01T00:00:00Z, never "now".
 */
export const KIT_EPOCH_SECONDS = 946684800;
export const KIT_FILE_MODE = 0o644;
export const KIT_DIR_MODE = 0o755;

/**
 * Downloads `url` and returns exactly the `entry.bytes` the manifest pins, or throws.
 *
 * Bounded without a clock on the whole transfer: the only timer is an IDLE one, re-armed by every
 * chunk, so a slow but moving download of any size completes and a connection that stops sending
 * (the failure that held a runner for hours) is aborted after `idleMs` of silence and counts as a
 * failed attempt. A body that ends short or runs long is a failed attempt too, caught here by the
 * pinned size and not left for the hash check to find. Failed attempts are retried `attempts` times
 * in all, each failure logged, then the last error is thrown.
 *
 * @param {string} url
 * @param {{ path: string, bytes: number }} entry
 * @param {{ fetchImpl?: typeof fetch, idleMs?: number, attempts?: number, backoffMs?: number, log?: (line: string) => void }} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function fetchPinned(url, entry, options = {}) {
  const { fetchImpl = fetch, idleMs = 60_000, attempts = 3, backoffMs = 2000 } = options;
  const log = options.log ?? ((line) => console.error(line));
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    let idle = setTimeout(() => controller.abort(new Error(`no byte for ${idleMs} ms`)), idleMs);
    const rearm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => controller.abort(new Error(`no byte for ${idleMs} ms`)), idleMs);
    };
    try {
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const out = new Uint8Array(entry.bytes);
      let offset = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > entry.bytes) {
          await reader.cancel();
          throw new Error(`more than the ${entry.bytes} bytes pinned`);
        }
        out.set(value, offset);
        offset += value.length;
        rearm();
      }
      if (offset !== entry.bytes) throw new Error(`${offset} bytes, the manifest pins ${entry.bytes}`);
      return out;
    } catch (err) {
      const reason = controller.signal.aborted ? controller.signal.reason : err;
      log(`${entry.path}: attempt ${attempt} of ${attempts} failed: ${reason?.message ?? reason}`);
      if (attempt >= attempts) throw new Error(`${entry.path}: ${reason?.message ?? reason} from ${url}`);
      await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt));
    } finally {
      clearTimeout(idle);
    }
  }
}
