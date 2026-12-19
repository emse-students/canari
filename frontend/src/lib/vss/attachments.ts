/**
 * THE FILES OF A REPORT (docs/wiki/protocols/vss-attachments.md). A picked file stays on the phone
 * until the report is filed: it is then encrypted with a key drawn for it, padded to a size class, cut
 * into chunks of one size and sent with the follow-up code. Its key, name and type go INSIDE the sealed
 * report, so the server holds chunks it cannot read, under a random id, beside a dossier.
 *
 * The chunk layout mirrors the server's own rules (`apps/social-service/src/vss/vss-blobs.ts`).
 */
import { compressImage, IMAGE_COMPRESS_PRESETS } from '$lib/media';
import { fromBase64, fromHex, toBase64, toHex } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import type { UploadedAnswerFile } from '$lib/forms/api';
import type { Selections } from '$lib/forms/fillAnswers';
import { VssError } from './engine';

/** The plaintext of one chunk: every chunk is this size. */
export const CHUNK_BYTES = 512 * 1024;
/** The size classes, in chunks (`BLOB_CHUNK_COUNTS` on the server). */
const CHUNK_COUNTS = [1, 2, 4, 8, 16, 24];
/** The largest file a report takes (owner, 2026-12-19: 10 MB). */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/** Files per report (owner, 2026-12-19). */
export const ATTACHMENTS_PER_REPORT = 5;
/** The length prefix of the padded plaintext. */
const LENGTH_BYTES = 4;
const LABEL = new TextEncoder().encode('canari-vss-blob-v1');

/** A file of a report, as the sealed report names it. Only its readers ever see this. */
export interface AttachmentRef {
  /** 16 random bytes, hex: what the server files the chunks under. */
  id: string;
  /** The AES-256-GCM key, base64. */
  key: string;
  chunks: number;
  name: string;
  type: string;
  size: number;
}

/** A file staged for a report and not sent yet: on this phone only. */
interface Staged {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** Prefix of an answer that names a staged file: what a file question holds until the report is sealed. */
const STAGED = 'vss-staged:';
const staged = new Map<string, Staged>();

/** Whether a report answer is a file of the report. */
export function isAttachmentRef(value: unknown): value is AttachmentRef {
  if (typeof value !== 'object' || value === null) return false;
  const ref = value as Record<string, unknown>;
  return (
    typeof ref.id === 'string' &&
    /^[0-9a-f]{32}$/.test(ref.id) &&
    typeof ref.key === 'string' &&
    typeof ref.chunks === 'number' &&
    CHUNK_COUNTS.includes(ref.chunks) &&
    typeof ref.name === 'string' &&
    typeof ref.type === 'string' &&
    typeof ref.size === 'number'
  );
}

/**
 * Keeps a picked file on this phone for the report being written: the file question's upload, with
 * nothing sent. A picture is re-encoded first, which drops its metadata (its place, its device).
 */
export async function stageAttachment(file: File): Promise<UploadedAnswerFile> {
  const picture = file.type.startsWith('image/');
  const clean = picture
    ? (await compressImage(file, ...Object.values(IMAGE_COMPRESS_PRESETS.chatHd))).file
    : file;
  if (clean.size > ATTACHMENT_MAX_BYTES) throw new VssError('attachment-too-large');
  const id = `${STAGED}${crypto.randomUUID()}`;
  staged.set(id, {
    name: clean.name || file.name,
    type: clean.type || file.type,
    bytes: new Uint8Array(await clean.arrayBuffer()),
  });
  Log.d('VSS', `a file was staged for the report (${picture ? 'picture' : 'document'})`);
  return { fileId: id, fileName: file.name, sizeBytes: clean.size, contentType: clean.type };
}

/** How many chunks a file of `size` bytes takes once padded. */
export function chunksFor(size: number): number {
  const needed = Math.ceil((size + LENGTH_BYTES) / CHUNK_BYTES);
  const count = CHUNK_COUNTS.find((c) => c >= needed);
  if (count === undefined) throw new VssError('attachment-too-large');
  return count;
}

/** The associated data of a chunk: the file and the place of the chunk in it, so none is moved. */
function chunkAad(id: string, index: number, count: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(LABEL.length + 16 + 8);
  out.set(LABEL);
  out.set(fromHex(id), LABEL.length);
  const view = new DataView(out.buffer);
  view.setUint32(LABEL.length + 16, index);
  view.setUint32(LABEL.length + 20, count);
  return out;
}

/** The nonce of a chunk: its index, unique under a key drawn for this file alone. */
function chunkNonce(index: number): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setUint32(8, index);
  return nonce;
}

const importKey = (raw: Uint8Array, use: KeyUsage) =>
  crypto.subtle.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, [use]);

/** A file encrypted for the server: its ref for the report, and its chunks in order. */
export interface SealedAttachment {
  ref: AttachmentRef;
  chunks: Uint8Array[];
}

/** Encrypts one file: a fresh key and id, the padded bytes cut into chunks of one size. */
async function sealAttachment(file: Staged): Promise<SealedAttachment> {
  const count = chunksFor(file.bytes.length);
  const padded = new Uint8Array(count * CHUNK_BYTES);
  new DataView(padded.buffer).setUint32(0, file.bytes.length);
  padded.set(file.bytes, LENGTH_BYTES);
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const id = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await importKey(rawKey, 'encrypt');
  const chunks: Uint8Array[] = [];
  for (let index = 0; index < count; index++) {
    const plain = padded.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES);
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: chunkNonce(index), additionalData: chunkAad(id, index, count) },
      key,
      plain
    );
    chunks.push(new Uint8Array(sealed));
  }
  const ref = {
    id,
    key: toBase64(rawKey),
    chunks: count,
    name: file.name,
    type: file.type,
    size: file.bytes.length,
  };
  rawKey.fill(0);
  return { ref, chunks };
}

/**
 * Seals every staged file the answers name, in place of its staged id: the answers the report will
 * hold, and the files to send once it is filed. At most {@link ATTACHMENTS_PER_REPORT}.
 */
export async function sealStagedAnswers(
  answers: Selections
): Promise<{ answers: Selections; files: SealedAttachment[] }> {
  const out: Selections = { ...answers };
  const files: SealedAttachment[] = [];
  for (const [question, value] of Object.entries(answers)) {
    if (typeof value !== 'string' || !value.startsWith(STAGED)) continue;
    const file = staged.get(value);
    if (!file) throw new VssError('attachment-lost');
    if (files.length >= ATTACHMENTS_PER_REPORT) throw new VssError('too-many-files');
    const sealed = await sealAttachment(file);
    out[question] = sealed.ref;
    files.push(sealed);
  }
  Log.d('VSS', `${files.length} files sealed for the report`);
  return { answers: out, files };
}

/** Forgets the staged files: the report was filed, or abandoned. */
export function forgetStaged(): void {
  staged.clear();
}

/** Where the chunks of a dossier's files are read, the depositor's way or a referent's. */
export interface ChunkSource {
  /** The chunks the server holds, per file id. */
  held(): Promise<{ blob: string; count: number; held: number[] }[]>;
  chunk(blob: string, index: number): Promise<string>;
}

/** Reads and decrypts one file of a report. Throws `attachment-missing` while a chunk is not there. */
export async function openAttachment(ref: AttachmentRef, source: ChunkSource): Promise<Blob> {
  const key = await importKey(fromBase64(ref.key), 'decrypt');
  const padded = new Uint8Array(ref.chunks * CHUNK_BYTES);
  for (let index = 0; index < ref.chunks; index++) {
    const sealed = fromBase64(await source.chunk(ref.id, index));
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: chunkNonce(index),
          additionalData: chunkAad(ref.id, index, ref.chunks),
        },
        key,
        new Uint8Array(sealed)
      );
    } catch {
      Log.w('VSS', 'a chunk of an attachment does not open under its key');
      throw new VssError('attachment-broken');
    }
    padded.set(new Uint8Array(plain), index * CHUNK_BYTES);
  }
  const length = new DataView(padded.buffer).getUint32(0);
  if (length !== ref.size || length > padded.length - LENGTH_BYTES) {
    Log.w('VSS', 'an attachment does not say the size its report gives');
    throw new VssError('attachment-broken');
  }
  return new Blob([padded.subarray(LENGTH_BYTES, LENGTH_BYTES + length)], {
    type: ref.type || 'application/octet-stream',
  });
}

/**
 * Sends the files of a filed report, skipping what the server already holds, so a send cut short
 * resumes where it stopped. `onProgress` is told the share of chunks held.
 */
export async function sendAttachments(
  files: SealedAttachment[],
  send: {
    held: ChunkSource['held'];
    put(blob: string, count: number, index: number, data: string): Promise<void>;
  },
  onProgress?: (share: number) => void
): Promise<void> {
  if (files.length === 0) return;
  const known = new Map((await send.held()).map((f) => [f.blob, new Set(f.held)]));
  const total = files.reduce((sum, f) => sum + f.chunks.length, 0);
  let done = 0;
  for (const file of files) {
    const held = known.get(file.ref.id) ?? new Set<number>();
    for (const [index, chunk] of file.chunks.entries()) {
      if (!held.has(index)) await send.put(file.ref.id, file.ref.chunks, index, toBase64(chunk));
      onProgress?.(++done / total);
    }
  }
  Log.d('VSS', `${files.length} files sent`);
}

/** The name a file is saved under: neutral, since the save path logs it (`downloadDecryptedFile`). */
export function savedName(ref: AttachmentRef, position: number): string {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(ref.name)?.[1]?.toLowerCase();
  return `piece-jointe-${position}${extension ? `.${extension}` : ''}`;
}
