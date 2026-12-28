import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compose, groupOf, measureDir, overLimit } from './composition.mjs';

describe('groupOf', () => {
  test('groups lib code by area, utils by sub-area, packages by name', () => {
    expect(groupOf('../../src/lib/services/CallService.ts')).toBe('services');
    expect(groupOf('../../src/lib/utils/chat/render.ts')).toBe('utils/chat');
    expect(groupOf('../../src/lib/utils/foo.ts')).toBe('utils');
    expect(groupOf('../../node_modules/@scope/pkg/x.js')).toBe('node_modules/@scope/pkg');
  });
});

describe('compose', () => {
  test('sums source bytes per group, largest first, skipping empty sources', () => {
    const map = {
      sources: [
        'src/lib/services/a.ts',
        'src/lib/services/b.ts',
        'src/lib/utils/chat/c.ts',
        'x.ts',
      ],
      sourcesContent: ['a'.repeat(10), 'b'.repeat(5), 'c'.repeat(30), null],
    };
    expect(compose(map)).toEqual([
      { group: 'utils/chat', bytes: 30 },
      { group: 'services', bytes: 15 },
    ]);
  });
});

describe('measureDir and overLimit', () => {
  test('reads chunk sizes and composition and flags a chunk over the limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chunkcomp-'));
    try {
      mkdirSync(join(dir, '_app'));
      writeFileSync(join(dir, '_app', 'big.js'), 'x'.repeat(2000));
      writeFileSync(
        join(dir, '_app', 'big.js.map'),
        JSON.stringify({ sources: ['src/lib/a/x.ts'], sourcesContent: ['y'.repeat(7)] })
      );
      writeFileSync(join(dir, '_app', 'small.js'), 'x'.repeat(100));
      const chunks = measureDir(dir);
      expect(chunks.map((c) => c.bytes)).toEqual([2000, 100]);
      expect(chunks[0].composition).toEqual([{ group: 'a', bytes: 7 }]);
      expect(chunks[1].composition).toBeNull();
      expect(overLimit(chunks, 1.5).length).toBe(1);
      expect(overLimit(chunks, 2).length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
