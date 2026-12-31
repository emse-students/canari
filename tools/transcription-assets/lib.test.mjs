import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { githubRawUrl, huggingFaceUrl, sha256, verifyAgainstManifest } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(join(here, '../../frontend/src/lib/transcription/assets.manifest.json'), 'utf8')
);
/** The documented rollback: whisper-small, one file copy away from being the live manifest. */
const rollback = JSON.parse(
  readFileSync(join(here, 'rollback/whisper-small-v2.manifest.json'), 'utf8')
);

describe('huggingFaceUrl', () => {
  it('builds the URL of the pinned commit', () => {
    const url = huggingFaceUrl({ repo: 'a/b', rev: 'a'.repeat(40), file: 'onnx/x.onnx' });
    expect(url).toBe(`https://huggingface.co/a/b/resolve/${'a'.repeat(40)}/onnx/x.onnx`);
  });
  it('refuses a branch name: a branch moves, a commit does not', () => {
    expect(() => huggingFaceUrl({ repo: 'a/b', rev: 'main', file: 'x' })).toThrow();
  });
});

describe('githubRawUrl', () => {
  it('builds the URL of the pinned commit and refuses a branch', () => {
    const rev = 'b'.repeat(40);
    expect(githubRawUrl({ repo: 'a/b', rev, file: 'web/x.wasm' })).toBe(
      `https://raw.githubusercontent.com/a/b/${rev}/web/x.wasm`
    );
    expect(() => githubRawUrl({ repo: 'a/b', rev: 'main', file: 'x' })).toThrow();
  });
});

describe('verifyAgainstManifest', () => {
  const bytes = new TextEncoder().encode('hello');
  const entry = { path: 'p', bytes: 5, sha256: sha256(bytes) };
  it('accepts the pinned bytes', () => {
    expect(() => verifyAgainstManifest(entry, bytes)).not.toThrow();
  });
  it('refuses a truncated file and a same-length different file', () => {
    expect(() => verifyAgainstManifest(entry, bytes.slice(0, 4))).toThrow(/bytes/);
    expect(() => verifyAgainstManifest(entry, new TextEncoder().encode('HELLO'))).toThrow(/sha256/);
  });
});

describe('the manifests', () => {
  for (const [name, m] of [
    ['live', manifest],
    ['rollback', rollback],
  ]) {
    it(`${name}: pins every remote file to a commit and every file to a hash`, () => {
      for (const file of m.files) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
        if (file.source.kind !== 'npm-package') expect(file.source.rev).toMatch(/^[0-9a-f]{40}$/);
      }
    });
  }

  it('the live one is the TinyASR kit, the rollback the whisper one, on different versions', () => {
    expect(manifest.engine).toBe('tinyasr');
    expect(rollback.engine).toBe('whisper');
    expect(manifest.version).not.toBe(rollback.version);
  });

  it('every path the TinyASR manifest names (packs, wasm, VAD, punctuation) is one of its files', () => {
    const paths = new Set(manifest.files.map((f) => f.path));
    for (const path of [
      ...Object.values(manifest.packs),
      ...Object.values(manifest.wasm),
      manifest.vad,
      manifest.punctuation,
    ]) {
      expect(paths.has(path), path).toBe(true);
    }
  });
});

describe('the rollback follows the onnxruntime-web the lockfile installs', () => {
  // The runtime wasm is COPIED from the installed package and checked against the manifest's
  // size and hash only at release time, in the image build. A dependency bump that forgets the
  // manifest therefore passed every pull-request gate and failed the release (1.12.2-alpha.2,
  // onnxruntime-web 1.31.0-dev to 1.31.1). The rollback manifest is the one that names it now:
  // this reads the exact pin, so a bump that leaves the rollback stale fails HERE.
  const frontendPackage = JSON.parse(
    readFileSync(join(here, '../../frontend/package.json'), 'utf8')
  );
  it('names the exact version package.json pins', () => {
    const pin = frontendPackage.dependencies['onnxruntime-web'];
    expect(pin).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(rollback.ortPackageVersion).toBe(pin);
  });
});
