import { describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENTS_PER_REPORT,
  CHUNK_BYTES,
  chunksFor,
  isAttachmentRef,
  openAttachment,
  savedName,
  sealStagedAnswers,
  sendAttachments,
  stageAttachment,
  type ChunkSource,
  type SealedAttachment,
} from './attachments';
import { VssError } from './engine';

const pdf = (bytes: number, name = 'plainte.pdf') =>
  new File([new Uint8Array(bytes).fill(7)], name, { type: 'application/pdf' });

/** A server that holds what was sent, chunk by chunk. */
function server() {
  const held = new Map<string, Map<number, string>>();
  const counts = new Map<string, number>();
  const source: ChunkSource = {
    held: async () =>
      [...held].map(([blob, chunks]) => ({
        blob,
        count: counts.get(blob)!,
        held: [...chunks.keys()].sort((a, b) => a - b),
      })),
    chunk: async (blob, index) => {
      const data = held.get(blob)?.get(index);
      if (data === undefined) throw new Error('404');
      return data;
    },
  };
  const put = vi.fn(async (blob: string, count: number, index: number, data: string) => {
    counts.set(blob, count);
    held.set(blob, (held.get(blob) ?? new Map()).set(index, data));
  });
  return { held, source, put };
}

async function sealOne(bytes: number): Promise<SealedAttachment> {
  const staged = await stageAttachment(pdf(bytes));
  const { files } = await sealStagedAnswers({ q: staged.fileId });
  return files[0];
}

describe("a report's files", () => {
  it('are padded to a class of whole chunks, at most 24', () => {
    expect(chunksFor(0)).toBe(1);
    expect(chunksFor(CHUNK_BYTES - 4)).toBe(1);
    expect(chunksFor(CHUNK_BYTES - 3)).toBe(2);
    expect(chunksFor(3 * CHUNK_BYTES)).toBe(4);
    expect(chunksFor(10 * 1024 * 1024)).toBe(24);
    expect(() => chunksFor(12 * 1024 * 1024)).toThrow(VssError);
  });

  it('are sealed in place of their staged id, sent, and read back whole', async () => {
    const staged = await stageAttachment(pdf(CHUNK_BYTES + 10));
    const { answers, files } = await sealStagedAnswers({ q: staged.fileId, other: 'texte' });
    expect(answers.other).toBe('texte');
    expect(isAttachmentRef(answers.q)).toBe(true);
    expect(answers.q).toMatchObject({ name: 'plainte.pdf', size: CHUNK_BYTES + 10, chunks: 2 });
    expect(files[0].chunks.every((c) => c.length === CHUNK_BYTES + 16)).toBe(true);

    const { source, put } = server();
    await sendAttachments(files, { held: source.held, put });
    const blob = await openAttachment(files[0].ref, source);
    expect(blob.size).toBe(CHUNK_BYTES + 10);
    expect(new Uint8Array(await blob.arrayBuffer()).every((b) => b === 7)).toBe(true);
    expect(blob.type).toBe('application/pdf');
  });

  it('resume a send cut short after what the server holds', async () => {
    const file = await sealOne(3 * CHUNK_BYTES);
    const { source, put } = server();
    put
      .mockImplementationOnce(put.getMockImplementation()!)
      .mockRejectedValueOnce(new Error('cut'));
    await expect(sendAttachments([file], { held: source.held, put })).rejects.toThrow('cut');
    const shares: number[] = [];
    await sendAttachments([file], { held: source.held, put }, (share) => shares.push(share));
    // The first chunk is not sent again.
    expect(put.mock.calls.map((call) => call[2])).toEqual([0, 1, 1, 2, 3]);
    expect(shares.at(-1)).toBe(1);
  });

  it('refuse a chunk moved, changed or from another file', async () => {
    const [a, b] = [await sealOne(3 * CHUNK_BYTES), await sealOne(3 * CHUNK_BYTES)];
    const { held, source, put } = server();
    await sendAttachments([a, b], { held: source.held, put });
    const chunksOf = (id: string) => held.get(id)!;
    const [first, second] = [chunksOf(a.ref.id).get(0)!, chunksOf(a.ref.id).get(1)!];
    chunksOf(a.ref.id).set(0, second).set(1, first);
    await expect(openAttachment(a.ref, source)).rejects.toEqual(new VssError('attachment-broken'));
    chunksOf(a.ref.id).set(0, chunksOf(b.ref.id).get(0)!).set(1, second);
    await expect(openAttachment(a.ref, source)).rejects.toEqual(new VssError('attachment-broken'));
    await expect(openAttachment({ ...b.ref, size: b.ref.size + 1 }, source)).rejects.toEqual(
      new VssError('attachment-broken')
    );
  });

  it('are five at most, and a staged file left behind is told', async () => {
    const answers: Record<string, string> = {};
    for (let i = 0; i <= ATTACHMENTS_PER_REPORT; i++) {
      answers[`q${i}`] = (await stageAttachment(pdf(10))).fileId;
    }
    await expect(sealStagedAnswers(answers)).rejects.toEqual(new VssError('too-many-files'));
    await expect(sealStagedAnswers({ q: 'vss-staged:gone' })).rejects.toEqual(
      new VssError('attachment-lost')
    );
  });

  it('are saved under a neutral name', () => {
    const ref = {
      id: '00'.repeat(16),
      key: '',
      chunks: 1,
      name: 'Plainte X.PDF',
      type: '',
      size: 1,
    };
    expect(savedName(ref, 2)).toBe('piece-jointe-2.pdf');
    expect(savedName({ ...ref, name: 'sans-extension' }, 1)).toBe('piece-jointe-1');
  });
});
