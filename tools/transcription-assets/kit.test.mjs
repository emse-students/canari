import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchPinned, KIT_EPOCH_SECONDS, sha256 } from './lib.mjs';

const BUILD = join(dirname(fileURLToPath(import.meta.url)), 'build.mjs');
const quiet = () => {};

/** A fetch whose body is the given chunks, then either ends or never answers again. */
function fakeFetch(chunks, { stall = false, status = 200 } = {}) {
  return async (_url, init) => {
    let i = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (i < chunks.length) return controller.enqueue(chunks[i++]);
        if (!stall) return controller.close();
        return new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason))
        );
      },
    });
    return new Response(body, { status });
  };
}

describe('fetchPinned', () => {
  const content = new TextEncoder().encode('0123456789');
  const entry = { path: 'm/x', bytes: content.length };
  const options = { idleMs: 40, backoffMs: 1, log: quiet };

  it('returns exactly the pinned bytes', async () => {
    const got = await fetchPinned('u', entry, {
      ...options,
      fetchImpl: fakeFetch([content.slice(0, 4), content.slice(4)]),
    });
    expect(Buffer.from(got).toString()).toBe('0123456789');
  });

  it('fails a stalled connection after the idle limit, on every attempt, and says so', async () => {
    const lines = [];
    const started = Date.now();
    await expect(
      fetchPinned('u', entry, {
        ...options,
        attempts: 2,
        log: (l) => lines.push(l),
        fetchImpl: fakeFetch([content.slice(0, 4)], { stall: true }),
      })
    ).rejects.toThrow(/no byte for 40 ms/);
    expect(lines).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('retries a truncated body and then succeeds', async () => {
    let call = 0;
    const got = await fetchPinned('u', entry, {
      ...options,
      fetchImpl: (url, init) =>
        fakeFetch(call++ === 0 ? [content.slice(0, 6)] : [content])(url, init),
    });
    expect(got.length).toBe(10);
    expect(call).toBe(2);
  });

  it('refuses a body longer than the pinned size and an HTTP error', async () => {
    await expect(
      fetchPinned('u', entry, {
        ...options,
        attempts: 1,
        fetchImpl: fakeFetch([new Uint8Array(11)]),
      })
    ).rejects.toThrow(/more than the 10 bytes/);
    await expect(
      fetchPinned('u', entry, { ...options, attempts: 1, fetchImpl: fakeFetch([], { status: 503 }) })
    ).rejects.toThrow(/HTTP 503/);
  });
});

/** Every path of a tree with what a tar of it would carry: its kind, size, mtime, mode and content hash. */
function fingerprint(dir) {
  const rows = [];
  const visit = (d) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      const st = statSync(full);
      const kind = st.isDirectory() ? 'd' : 'f';
      rows.push([
        relative(dir, full),
        kind,
        st.isDirectory() ? 0 : st.size,
        Math.floor(st.mtimeMs / 1000),
        process.platform === 'win32' ? 0 : st.mode & 0o777,
        st.isDirectory() ? '' : sha256(readFileSync(full)),
      ]);
      if (st.isDirectory()) visit(full);
    }
  };
  visit(dir);
  return rows;
}

describe('the kit tree is deterministic, so its Docker layer keeps one digest', () => {
  it('two builds, seconds apart, carry the same names, modes, times and bytes - all at the fixed epoch', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'kit-test-'));
    try {
      const mirror = join(scratch, 'mirror');
      const files = { 'cfg.json': '{"a":1}', 'onnx/model.onnx': 'weights-weights-weights' };
      const manifest = { version: 'v9', files: [] };
      for (const [file, text] of Object.entries(files)) {
        const target = join(mirror, 'org/model', file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
        manifest.files.push({
          path: `model/${file}`,
          bytes: text.length,
          sha256: sha256(new TextEncoder().encode(text)),
          source: { kind: 'huggingface', repo: 'org/model', rev: 'a'.repeat(40), file },
        });
      }
      const manifestPath = join(scratch, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const build = (out) => {
        const run = Bun.spawnSync(
          [process.execPath, BUILD, '--out', out, '--hf-mirror', mirror, '--manifest', manifestPath],
          { stdout: 'pipe', stderr: 'pipe' }
        );
        expect(run.exitCode).toBe(0);
      };
      build(join(scratch, 'one'));
      await new Promise((resolve) => setTimeout(resolve, 1100));
      build(join(scratch, 'two'));
      const first = fingerprint(join(scratch, 'one'));
      const second = fingerprint(join(scratch, 'two'));
      expect(second).toEqual(first);
      expect(first.length).toBeGreaterThanOrEqual(5);
      for (const row of first) expect(row[3]).toBe(KIT_EPOCH_SECONDS);
      // A third run over the SAME directory keeps the files (no download) and keeps the tree identical.
      build(join(scratch, 'one'));
      expect(fingerprint(join(scratch, 'one'))).toEqual(first);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('the attribution NOTICE is pinned and shipped in the kit', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const shipped = JSON.parse(
    readFileSync(join(here, '../../frontend/src/lib/transcription/assets.manifest.json'), 'utf8')
  );

  it('the shipped manifest pins the tracked NOTICE by size and SHA-256 and names every third party', () => {
    const bytes = readFileSync(join(here, 'NOTICE'));
    expect(shipped.notice.bytes).toBe(bytes.length);
    expect(shipped.notice.sha256).toBe(sha256(bytes));
    const text = bytes.toString('utf8');
    for (const name of ['TinyASR', 'Apache License', 'Silero VAD', 'MIT License']) {
      expect(text).toContain(name);
    }
    // The client downloads `files` only: the notice must never be one of them.
    expect(shipped.files.some((f) => f.path === shipped.notice.path)).toBe(false);
  });

  it('a build writes the NOTICE at the kit root, and refuses a NOTICE that differs from its pin', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'kit-notice-'));
    try {
      const run = (notice, out) => {
        const manifestPath = join(scratch, `m-${out}.json`);
        writeFileSync(manifestPath, JSON.stringify({ version: 'v9', files: [], notice }));
        return Bun.spawnSync(
          [process.execPath, BUILD, '--out', join(scratch, out), '--manifest', manifestPath],
          { stdout: 'pipe', stderr: 'pipe' }
        );
      };
      expect(run(shipped.notice, 'good').exitCode).toBe(0);
      expect(readFileSync(join(scratch, 'good/v9/NOTICE'), 'utf8')).toContain('TinyASR');
      const bad = run({ ...shipped.notice, sha256: '0'.repeat(64) }, 'bad');
      expect(bad.exitCode).not.toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
