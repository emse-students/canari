/**
 * LiveSegmentStore - the sealed segments of lives, in a Garage node of their own (`garage-live`),
 * OUTSIDE the object store the nightly backup reads.
 *
 * WHY A SECOND NODE (slice 4 of moving media-service's state off the replica,
 * docs/wiki/services/media-state-postgres.md "Moving the state to Postgres (owner, 2026-12-05)"; live replays D2 of 2026-11-09: "replays are never in
 * backups"). `backup-objects.sh` snapshots the whole `garage_data` volume, and Garage keeps an object
 * as content-addressed blocks rather than under its key, so no bucket or prefix of THAT node can be
 * left out of a snapshot - the "prefix the backup excludes" decided on 2026-12-05 cannot be honoured
 * there. A segment therefore lives on a second, single-node Garage whose volumes the backup's
 * allowlist never names. Before this slice the store was a directory on a per-replica volume
 * (`live_segments`): fine for one container, wrong for two, because a segment written by one replica
 * was invisible to the other. An S3 node is shared by construction, so any replica stores, serves,
 * trims and purges any live's segments, and the purge's proof (a re-listing that answers 0) holds
 * across replicas.
 *
 * Layout: the key is `live/<liveId>/<name>`, as before. The keys are built and checked as two uuids by
 * {@link LiveSegmentsService}; this class refuses anything that is not exactly that shape again, as the
 * store's own rule.
 *
 * Atomicity: an S3 PUT is atomic, so a reader sees a whole segment or none (the old staging directory
 * and rename are gone with the disk).
 *
 * "Folders": S3 has none, so a live with no object left does not exist, which is what the orphan
 * reaper's folder listing ({@link listPrefixes}, a delimiter listing) must report.
 *
 * NO LEGACY VOLUME. The directory a build before slice 4 wrote to (`live_segments`) is no longer
 * mounted (slice 5: an `overlap` service holds no writable volume), so its segments are not moved
 * into the node: a replay in flight at the first release carrying it is lost, which D2 declares
 * disposable ([media-service](../../../../docs/wiki/services/media-service.md#slice-5-the-flip-built-2026-12-07)).
 *
 * The interface is the subset of {@link StorageService} the live segments use, so
 * {@link LiveSegmentsService} reads the same over either store.
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as Minio from 'minio';
import { Readable } from 'stream';
import { LIVE_KEY_PREFIX as STORE_PREFIX, type StoredObject } from './storage.service';

/** The default bucket of the live node (`GARAGE_LIVE_BUCKET`). */
export const LIVE_BUCKET_DEFAULT = 'canari-live';

/**
 * The calls of the S3 client this store makes - a subset of `Minio.Client`, so a spec can run the
 * store against a map. Production wires the real client ({@link LiveSegmentStore.constructor}).
 */
export interface LiveObjectClient {
  bucketExists(bucket: string): Promise<boolean>;
  makeBucket(bucket: string): Promise<unknown>;
  putObject(
    bucket: string,
    key: string,
    data: Buffer,
    size: number,
    meta?: Minio.ItemBucketMetadata
  ): Promise<unknown>;
  statObject(bucket: string, key: string): Promise<{ size: number }>;
  getObject(bucket: string, key: string): Promise<Readable>;
  removeObject(bucket: string, key: string): Promise<void>;
  listObjectsV2(bucket: string, prefix: string, recursive: boolean): NodeJS.EventEmitter;
}

/** One entry of a listing: an object, or (non-recursive) a common prefix. */
interface ListedEntry {
  name?: string;
  prefix?: string;
  size?: number;
  lastModified?: Date;
}

/** Whether an S3 error says the key is absent (a HEAD answers `NotFound`, a GET `NoSuchKey`). */
function isAbsent(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === 'NoSuchKey' || code === 'NotFound';
}

@Injectable()
export class LiveSegmentStore implements OnModuleInit {
  private readonly logger = new Logger(LiveSegmentStore.name);
  private client: LiveObjectClient;
  private bucket: string;

  /**
   * No parameter, so Nest injects nothing. The live node is `GARAGE_LIVE_ENDPOINT` /
   * `GARAGE_LIVE_PORT` / `GARAGE_LIVE_BUCKET`; the key, the secret, the region and SSL are the media
   * node's (one S3 identity, nothing new to rotate).
   */
  constructor() {
    this.bucket = process.env.GARAGE_LIVE_BUCKET ?? LIVE_BUCKET_DEFAULT;
    const accessKey = process.env.GARAGE_ACCESS_KEY_ID;
    const secretKey = process.env.GARAGE_SECRET_ACCESS_KEY;
    if (!accessKey) throw new Error('GARAGE_ACCESS_KEY_ID is required');
    if (!secretKey) throw new Error('GARAGE_SECRET_ACCESS_KEY is required');
    this.client = new Minio.Client({
      endPoint: process.env.GARAGE_LIVE_ENDPOINT ?? 'localhost',
      port: parseInt(process.env.GARAGE_LIVE_PORT ?? '3900', 10),
      useSSL: process.env.GARAGE_USE_SSL === 'true',
      region: process.env.GARAGE_REGION,
      accessKey,
      secretKey,
    }) as unknown as LiveObjectClient;
  }

  /** Replaces the S3 client and bucket: for specs only (production never calls it). */
  useClient(client: LiveObjectClient, bucket = LIVE_BUCKET_DEFAULT): void {
    this.client = client;
    this.bucket = bucket;
  }

  /** Makes sure the bucket exists. */
  async onModuleInit(): Promise<void> {
    if (!(await this.client.bucketExists(this.bucket))) {
      await this.client.makeBucket(this.bucket);
      this.logger.log(`[LIVE_STORE] created bucket ${this.bucket}`);
    }
    this.logger.log(
      `[LIVE_STORE] live segments are stored in bucket ${this.bucket} of the live node (not backed up)`
    );
  }

  /** Refuses a key that is not exactly `live/<folder>/<name>` (so a listing or delete can never name more). */
  private assertKey(key: string): void {
    if (!key.startsWith(STORE_PREFIX)) {
      throw new Error(`live segment store holds ${STORE_PREFIX} keys only, refused ${key}`);
    }
    const parts = key.split('/');
    if (parts.length !== 3 || parts.some((p) => p === '' || p === '.' || p === '..')) {
      throw new Error(`key ${key} is not live/<folder>/<name>: refused by the live segment store`);
    }
  }

  /** Stores one segment; the PUT is atomic. */
  async put(key: string, data: Buffer, size: number): Promise<void> {
    this.assertKey(key);
    if (data.length !== size) {
      throw new Error(`live segment ${key}: ${data.length} bytes given, ${size} declared`);
    }
    try {
      await this.client.putObject(this.bucket, key, data, size, {
        'Content-Type': 'application/octet-stream',
      });
    } catch (err) {
      this.logger.error(`[LIVE_STORE] ${key} not stored: ${String(err)}`);
      throw err;
    }
  }

  /** The stored length of a segment, or null when there is none. */
  async size(key: string): Promise<number | null> {
    this.assertKey(key);
    try {
      return (await this.client.statObject(this.bucket, key)).size;
    } catch (err) {
      if (isAbsent(err)) return null;
      throw err;
    }
  }

  /** One segment as a stream, or null when there is none (the answer headers are read here, so an absent key is a null). */
  async get(key: string): Promise<Readable | null> {
    this.assertKey(key);
    try {
      return await this.client.getObject(this.bucket, key);
    } catch (err) {
      if (isAbsent(err)) return null;
      throw err;
    }
  }

  /** Deletes one segment; an absent one is not a failure (the S3 delete is idempotent). */
  async delete(key: string): Promise<void> {
    this.assertKey(key);
    await this.client.removeObject(this.bucket, key);
  }

  /** Every segment whose key starts with `prefix` (`live/` or `live/<liveId>/`), with its size and time. */
  async listObjects(prefix = STORE_PREFIX): Promise<StoredObject[]> {
    if (!prefix.startsWith(STORE_PREFIX)) {
      throw new Error(`live segment store lists ${STORE_PREFIX} only, asked ${prefix}`);
    }
    const entries = await this.list(prefix, true);
    return entries
      .filter((e) => e.name)
      .map((e) => ({
        id: e.name as string,
        size: e.size ?? 0,
        lastModifiedMs: e.lastModified ? e.lastModified.getTime() : null,
      }));
  }

  /** The folders one level under `live/` (`live/<liveId>/`), the only prefix this store lists. */
  async listPrefixes(prefix: string): Promise<string[]> {
    if (prefix !== STORE_PREFIX) {
      throw new Error(`live segment store lists ${STORE_PREFIX} only, asked ${prefix}`);
    }
    const entries = await this.list(STORE_PREFIX, false);
    return entries.filter((e) => e.prefix).map((e) => e.prefix as string);
  }

  /** One listing, collected. */
  private list(prefix: string, recursive: boolean): Promise<ListedEntry[]> {
    return new Promise((resolve, reject) => {
      const entries: ListedEntry[] = [];
      const stream = this.client.listObjectsV2(this.bucket, prefix, recursive);
      stream.on('data', (entry: ListedEntry) => entries.push(entry));
      stream.on('end', () => resolve(entries));
      stream.on('error', (err: unknown) => {
        this.logger.error(`[LIVE_STORE] listing ${prefix} failed: ${String(err)}`);
        reject(err);
      });
    });
  }
}
