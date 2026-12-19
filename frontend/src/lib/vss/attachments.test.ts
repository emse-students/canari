import { describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENTS_PER_REPORT,
  CHUNK_BYTES,
  chunksFor,
  isAttachmentRef,
  openAttachment,
  resumeAttachment,
  savedName,
  sealStagedAnswers,
  sendAttachments,
  stageAttachment,
  type ChunkSource,
  type SealedAttachment,
} from './attachments';
import { VssError } from './engine';
import { compressImage } from '$lib/media';
import { ImageNotCleanableError } from '$lib/utils/imageFormat';

// The real cleaner, watched: every file goes through it, and it alone knows a picture by its bytes
// (media.compressImage.test.ts). This engine has no canvas, so a picture is stood in for.
vi.mock('$lib/media', async (actual) => {
  const media = await actual<typeof import('$lib/media')>();
  return { ...media, compressImage: vi.fn(media.compressImage) };
});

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
    // The picked name, which often dates or places a file, does not travel: only its extension.
    expect(answers.q).toMatchObject({ name: 'fichier.pdf', size: CHUNK_BYTES + 10, chunks: 2 });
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

  it('are finished from the follow-up page, from the same file picked again and no other', async () => {
    const file = await sealOne(3 * CHUNK_BYTES);
    const { source, put } = server();
    put
      .mockImplementationOnce(put.getMockImplementation()!)
      .mockRejectedValueOnce(new Error('the app was killed'));
    await expect(sendAttachments([file], { held: source.held, put })).rejects.toThrow('killed');

    // The chunks sealed on the filing page are gone with it: the report's key seals the rest.
    const other = new File([new Uint8Array(3 * CHUNK_BYTES).fill(8)], 'plainte.pdf');
    await expect(resumeAttachment(file.ref, other, { held: source.held, put })).rejects.toEqual(
      new VssError('attachment-not-same')
    );
    await resumeAttachment(file.ref, pdf(3 * CHUNK_BYTES), { held: source.held, put });
    expect(put.mock.calls.map((call) => call[2])).toEqual([0, 1, 1, 2, 3]);
    const blob = await openAttachment(file.ref, source);
    expect(new Uint8Array(await blob.arrayBuffer()).every((b) => b === 7)).toBe(true);
  });

  it('go through the cleaner whatever the picker labelled them, and a picture it refuses is told', async () => {
    const unlabelled = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'IMG_1', { type: '' });
    vi.mocked(compressImage).mockRejectedValueOnce(
      new ImageNotCleanableError('jpeg', 'undecodable')
    );
    await expect(stageAttachment(unlabelled)).rejects.toEqual(
      new VssError('attachment-not-cleanable')
    );
    expect(compressImage).toHaveBeenLastCalledWith(
      unlabelled,
      expect.any(Number),
      expect.any(Number),
      expect.any(Number)
    );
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
      sha256: '00'.repeat(32),
    };
    expect(savedName(ref, 2)).toBe('piece-jointe-2.pdf');
    expect(savedName({ ...ref, name: 'sans-extension' }, 1)).toBe('piece-jointe-1');
  });
});
