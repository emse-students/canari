import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { huggingFaceUrl, sha256, verifyAgainstManifest } from './lib.mjs';

const manifest = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '../../frontend/src/lib/transcription/assets.manifest.json'
    ),
    'utf8'
  )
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

describe('the manifest', () => {
  it('pins every Hugging Face file to a commit and every file to a hash', () => {
    for (const file of manifest.files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      if (file.source.kind === 'huggingface') expect(file.source.rev).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});
