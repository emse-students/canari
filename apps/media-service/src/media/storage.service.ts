/**
 * StorageService - abstraction over an S3-compatible object store (Garage; formerly MinIO).
 *
 * The service ONLY stores opaque bytes.  It has no knowledge of encryption
 * keys and cannot inspect the content of any uploaded file.
 *
 * Configuration via environment variables:
 *   GARAGE_ENDPOINT          (default: localhost)
 *   GARAGE_PORT              (default: 3900)
 *   GARAGE_USE_SSL           (default: false)
 *   GARAGE_ACCESS_KEY_ID     - the key Garage provisions on first boot, not a second one
 *   GARAGE_SECRET_ACCESS_KEY
 *   GARAGE_BUCKET            (default: canari-media)
 *   GARAGE_REGION            (must match `s3_region` in infrastructure/garage/garage.toml)
 *
 * The `minio` npm package is a generic S3 client and is kept as the client library; nothing
 * about it implies a MinIO server. MinIO itself is gone since the 2026-08-14 cutover
 * (docs/wiki/infrastructure/docker.md).
 */
import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import * as Minio from 'minio';
import * as fs from 'fs';
import { Readable } from 'stream';
import { UPLOAD_STAGING_PREFIX } from './upload-session-store';

/** One object as the store describes it. The service never learns anything else about it. */
export interface StoredObject {
  /** Object key, which for chat media is the media id. */
  id: string;
  size: number;
  /**
   * Null when the store did not report one. Kept as a state rather than defaulted to "now" or to
   * the epoch: either default would silently move the object into an age bucket it does not belong
   * in, and the panel's whole job is to say which bucket things are in.
   */
  lastModifiedMs: number | null;
}

/**
 * The key prefix of every live segment, and the one prefix this store REFUSES to write: the sealed
 * segments of lives live in `LiveSegmentStore` (the `live_segments` volume) because this store is
 * backed up and they must never be (live replays WP-R3, docs/wiki/live-replays.md, D2). Declared
 * here, the module both live files import, so the three uses are one value.
 */
export const LIVE_KEY_PREFIX = 'live/';

/** Throws when a key belongs to the store that is never backed up - a write that would put it in a backup. */
function assertBackedUpKey(objectId: string): void {
  if (objectId.startsWith(LIVE_KEY_PREFIX)) {
    throw new Error(
      `${objectId} is a live segment key: it belongs to the live segment store, never to the backed-up object store`
    );
  }
}

/**
 * How long a concatenation may go with NO progress at all (no byte read from a staged part, no
 * pull by the uploader) before it is ended with an error. Not a deadline on the work: the clock is
 * re-armed by every chunk, so a slow transfer never trips it.
 *
 * WHY A TIMER AT ALL. TCP keepalive (which neither minio-js nor Node's default agent enables) would
 * catch a peer whose HOST is gone - the kernel's probes go unanswered and the socket errors - but not
 * a peer that is alive and simply stops reading or answering: its kernel keeps acknowledging probes
 * while the request sits for ever, and neither the client library nor Node ends it, so the
 * `complete` would hold its claim for ever. Progress is the one signal that separates a slow
 * transfer from a stuck one, hence a progress watchdog rather than a deadline.
 *
 * minio-js 8 offers no abort signal, so on a stall the failure is raised by this service itself
 * (`putConcatenated` races the PUT against the watchdog): the abandoned request is left to die with
 * its socket, and the incomplete multipart upload is removed.
 */
export function storeStallMs(): number {
  return Number.parseInt(process.env.MEDIA_STORE_STALL_MS ?? '', 10) || 60_000;
}

/** S3 multipart part size; 5 MiB is the smallest minio-js accepts (the S3 minimum too). */
export const STORE_PART_BYTES = 5 * 1024 * 1024;

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: Minio.Client;
  /** Same store, 5 MiB part size: `putFileStream` only. */
  private readonly streamClient: Minio.Client;
  private readonly bucket: string;

  constructor() {
    this.bucket = process.env.GARAGE_BUCKET ?? 'canari-media';
    const options: Minio.ClientOptions = {
      endPoint: process.env.GARAGE_ENDPOINT ?? 'localhost',
      port: parseInt(process.env.GARAGE_PORT ?? '3900', 10),
      useSSL: process.env.GARAGE_USE_SSL === 'true',
      // Garage's S3 API signs with the region declared in garage.toml; the client otherwise
      // defaults to us-east-1 and every request is refused. Not optional here.
      region: process.env.GARAGE_REGION,
      accessKey: (() => {
        const v = process.env.GARAGE_ACCESS_KEY_ID;
        if (!v) throw new Error('GARAGE_ACCESS_KEY_ID is required');
        return v;
      })(),
      secretKey: (() => {
        const v = process.env.GARAGE_SECRET_ACCESS_KEY;
        if (!v) throw new Error('GARAGE_SECRET_ACCESS_KEY is required');
        return v;
      })(),
    };
    this.client = new Minio.Client(options);
    // minio-js reads a whole object into ONE buffer when it is no larger than `partSize` (default
    // 64 MiB) and only goes multipart above it. A SECOND client, used by `putFileStream` alone, so
    // that a staged upload is sent in 5 MiB parts (heap bounded to one part) while `put()` and every
    // other call keep the default behaviour. `partSize` is a CLIENT option; nothing per call.
    this.streamClient = new Minio.Client({ ...options, partSize: STORE_PART_BYTES });
  }

  async onModuleInit() {
    const exists = await this.client.bucketExists(this.bucket);
    if (!exists) {
      await this.client.makeBucket(this.bucket);
      this.logger.log(`Created bucket: ${this.bucket}`);
    }
  }

  /**
   * Store an opaque encrypted blob.
   * @param objectId  Pre-generated UUID used as the object key.
   * @param data      Raw encrypted bytes (the server never decrypts this).
   * @param size      Size in bytes (required by MinIO client).
   */
  async put(objectId: string, data: Buffer, size: number): Promise<void> {
    assertBackedUpKey(objectId);
    const stream = Readable.from(data);
    await this.client.putObject(this.bucket, objectId, stream, size, {
      'Content-Type': 'application/octet-stream',
      'x-amz-meta-encrypted': 'true',
    });
  }

  /**
   * Store an opaque encrypted blob from a local file, streamed (one 5 MiB part in memory at a time
   * above that size). minio-js never aborts a multipart upload that failed, so on failure the read
   * stream is destroyed and the incomplete upload of this key is removed here, with the cause logged;
   * the original error is rethrown.
   */
  async putFileStream(objectId: string, filePath: string, size: number): Promise<void> {
    assertBackedUpKey(objectId);
    const source = fs.createReadStream(filePath);
    try {
      await this.streamClient.putObject(this.bucket, objectId, source, size, {
        'Content-Type': 'application/octet-stream',
        'x-amz-meta-encrypted': 'true',
      });
    } catch (err) {
      this.logger.error(`Streamed store of ${objectId} failed, aborting it: ${String(err)}`);
      source.destroy();
      try {
        await this.streamClient.removeIncompleteUpload(this.bucket, objectId);
      } catch (abortErr) {
        this.logger.error(`Incomplete upload of ${objectId} not removed: ${String(abortErr)}`);
      }
      throw err;
    }
  }

  /**
   * Stores one staged PART of an upload session (slice 3) under its attempt key
   * (`upload-staging/<session>/<index>-<attempt>`). A PUT of an object is atomic: the key holds the
   * whole part or nothing, so no torn part is ever recorded.
   */
  async putStagedPart(key: string, data: Buffer): Promise<void> {
    if (!key.startsWith(UPLOAD_STAGING_PREFIX)) {
      throw new Error(`${key} is not a staging key`);
    }
    await this.client.putObject(this.bucket, key, data, data.length, {
      'Content-Type': 'application/octet-stream',
    });
  }

  /**
   * Stores `objectId` as the concatenation of the staged parts `keys`, in order, streamed (one 5 MiB
   * part of the destination in memory at a time): what an upload session's `complete` stores, read
   * back from the store rather than from a replica's disk, so any replica can run it. On failure the
   * read is ended and the incomplete multipart upload removed, as {@link putFileStream} does.
   */
  async putConcatenated(objectId: string, keys: readonly string[], size: number): Promise<void> {
    assertBackedUpKey(objectId);
    const parts = this.client;
    const bucket = this.bucket;
    // The staged parts being read right now: destroyed with the source when the store fails, so no
    // download is left open on a dead concatenation.
    const stallMs = storeStallMs();
    const reading = new Set<Readable>();
    let stalled: NodeJS.Timeout | undefined;
    // Rejected by the watchdog: a PUT stuck mid-request pulls nothing and may never reject once the
    // source is destroyed, so the failure cannot rely on the client noticing.
    let tripped!: (err: Error) => void;
    const stall = new Promise<never>((_resolve, reject) => (tripped = reject));
    stall.catch(() => undefined);
    const progress = () => {
      clearTimeout(stalled);
      stalled = setTimeout(() => {
        this.logger.error(
          `Concatenated store of ${objectId} made no progress for ${stallMs} ms, ending it`
        );
        const err = new Error(`concatenation of ${objectId} stalled`);
        source.destroy(err);
        for (const part of reading) part.destroy(err);
        tripped(err);
      }, stallMs);
      stalled.unref();
    };
    const source: Readable = Readable.from(
      (async function* () {
        try {
          progress();
          for (const key of keys) {
            const part = (await parts.getObject(bucket, key)) as Readable;
            reading.add(part);
            try {
              for await (const chunk of part as AsyncIterable<Buffer>) {
                progress();
                yield chunk;
                // Pulled again: the uploader is alive.
                progress();
              }
            } finally {
              reading.delete(part);
            }
          }
        } finally {
          clearTimeout(stalled);
        }
      })()
    );
    try {
      await Promise.race([
        this.streamClient.putObject(this.bucket, objectId, source, size, {
          'Content-Type': 'application/octet-stream',
          'x-amz-meta-encrypted': 'true',
        }),
        stall,
      ]);
      clearTimeout(stalled);
    } catch (err) {
      this.logger.error(`Concatenated store of ${objectId} failed, aborting it: ${String(err)}`);
      clearTimeout(stalled);
      source.destroy();
      for (const part of reading) part.destroy();
      try {
        await this.streamClient.removeIncompleteUpload(this.bucket, objectId);
      } catch (abortErr) {
        this.logger.error(`Incomplete upload of ${objectId} not removed: ${String(abortErr)}`);
      }
      throw err;
    }
  }

  /**
   * Deletes the staged objects `keys` (one request). Throws when the store refused any of them,
   * naming how many: the caller logs it, and the staging sweep deletes what a gone session left.
   */
  async deleteStaged(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    for (const key of keys) {
      if (!key.startsWith(UPLOAD_STAGING_PREFIX)) throw new Error(`${key} is not a staging key`);
    }
    const answers = await this.client.removeObjects(this.bucket, [...keys]);
    const refused = (answers ?? []).filter((a) => a && a.Error);
    if (refused.length > 0) {
      throw new Error(
        `${refused.length} of ${keys.length} staged object(s) not deleted (first: ${refused[0]?.Error?.Code ?? 'unknown'})`
      );
    }
  }

  /**
   * Retrieve an encrypted blob as a stream. Returns null if not found.
   */
  async get(objectId: string): Promise<Readable | null> {
    try {
      return await this.client.getObject(this.bucket, objectId);
    } catch (err: any) {
      if (err?.code === 'NoSuchKey') return null;
      throw err;
    }
  }

  /**
   * The stored length of a blob, or null if there is none - what a `Range` request is measured
   * against. A HEAD on a missing key answers `NotFound` (no body to carry `NoSuchKey`), so both
   * codes mean absent.
   */
  async size(objectId: string): Promise<number | null> {
    try {
      const stat = await this.client.statObject(this.bucket, objectId);
      return stat.size;
    } catch (err: any) {
      if (err?.code === 'NotFound' || err?.code === 'NoSuchKey') return null;
      throw err;
    }
  }

  /**
   * `length` bytes of a blob from `offset`, as a stream - the part a `Range` request asked for,
   * read from the store as a part rather than fetched whole and sliced here. Null if not found.
   */
  async getRange(objectId: string, offset: number, length: number): Promise<Readable | null> {
    try {
      return await this.client.getPartialObject(this.bucket, objectId, offset, length);
    } catch (err: any) {
      if (err?.code === 'NoSuchKey') return null;
      throw err;
    }
  }

  /** Delete a stored blob. */
  async delete(objectId: string): Promise<void> {
    await this.client.removeObject(this.bucket, objectId);
  }

  /**
   * Every object in the bucket, with the two facts the admin panel needs about each: how big it is
   * and when it last changed. The S3 client has no bucket-size API, so the full list has to be
   * streamed either way - returning it instead of a running total costs nothing and is what lets
   * the caller tell "media grew" apart from "the retention stopped working" without a second pass.
   *
   * Acceptable at this bucket's current scale (low hundreds of objects); past that it would need
   * the server-side data-usage API, and the panel would lose the per-object breakdown with it.
   *
   * `prefix` narrows the listing to the keys that start with it - `live/`, for the boot drain of
   * the segments a release before WP-R3 stored here ({@link LiveSegmentsService.drainObjectStore}).
   */
  async listObjects(prefix = ''): Promise<StoredObject[]> {
    return new Promise((resolve, reject) => {
      const objects: StoredObject[] = [];
      const stream = this.client.listObjectsV2(this.bucket, prefix, true);
      stream.on('data', (obj) => {
        if (!obj.name) return;
        objects.push({
          id: obj.name,
          size: obj.size ?? 0,
          lastModifiedMs: obj.lastModified ? obj.lastModified.getTime() : null,
        });
      });
      stream.on('end', () => resolve(objects));
      stream.on('error', reject);
    });
  }
}
