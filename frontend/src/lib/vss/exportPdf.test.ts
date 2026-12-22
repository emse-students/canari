/** What leaves a referent's phone in an export: said by the pure line builder, never by the PDF. */
import { describe, expect, it } from 'vitest';
import { exportLines } from './exportPdf';
import { EMPTY_DOCUMENT } from './document';
import type { TalkLine } from './ownDossier.svelte';

const document = {
  ...EMPTY_DOCUMENT,
  questions: [
    { id: 'q1', type: 'short_text', label: 'What happened?' },
    {
      id: 'q2',
      type: 'file',
      label: 'Any proof?',
    },
  ] as never,
};
const file = {
  id: 'aa'.repeat(16),
  key: 'secretkey',
  chunks: 1,
  name: 'photo-du-12-mars.jpg',
  type: 'image/jpeg',
  size: 10,
  sha256: 'ff'.repeat(32),
};

const run = (talk: TalkLine[]) =>
  exportLines({
    state: 'Taken',
    document,
    answers: { q1: 'A thing', q2: file } as never,
    talk,
    nameOf: (a) => `name-${a}`,
  });

describe('exportLines', () => {
  it('puts the report under its questions and the talk after it', () => {
    const lines = run([
      { kind: 'message', seq: 1, account: null, text: 'hello' },
      { kind: 'message', seq: 2, account: 'ana', text: 'hi' },
      { kind: 'arrival', seq: 3, account: 'bob' },
    ]).map((l) => l.text);
    expect(lines).toContain('What happened?');
    expect(lines).toContain('A thing');
    expect(lines.findIndex((l) => l === 'A thing')).toBeLessThan(
      lines.findIndex((l) => l.endsWith(': hello'))
    );
    expect(lines.some((l) => l.endsWith('name-ana: hi'.slice(0)))).toBe(true);
    // Somebody who began to read is no part of what the person said.
    expect(lines.some((l) => l.includes('bob'))).toBe(false);
  });

  it('lists an attached file by its neutral name and never carries its key or id', () => {
    const text = run([])
      .map((l) => l.text)
      .join('\n');
    expect(text).toContain('piece-jointe-1.jpg');
    expect(text).not.toContain('photo-du-12-mars');
    expect(text).not.toContain('secretkey');
    expect(text).not.toContain(file.id);
  });

  it('carries the life cycle lines of the talk', () => {
    const text = run([
      { kind: 'life', seq: 1, account: 'ana', event: 'take-charge', years: null, text: null },
    ])
      .map((l) => l.text)
      .join('\n');
    expect(text).toContain('name-ana');
  });
});

describe('exportLines title', () => {
  it('names no scheme: the file says nothing of where it comes from', () => {
    const [title] = run([]);
    expect(title.heading).toBe(true);
    expect(title.text).not.toContain(' - ');
  });
});
