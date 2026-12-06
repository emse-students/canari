/// <reference types="jest" />

/**
 * StorageService.putFileStream: the 5 MiB part size is scoped to it, and a failed streamed upload is
 * cleaned up. The S3 client is a stub; whether Garage accepts the multipart path is NOT proven here.
 */
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';

const created: Array<Record<string, unknown>> = [];
const clients: Array<{
  putObject: jest.Mock;
  getObject: jest.Mock;
  removeIncompleteUpload: jest.Mock;
}> = [];

jest.mock('minio', () => ({
  Client: jest.fn().mockImplementation((options: Record<string, unknown>) => {
    created.push(options);
    const client = {
      putObject: jest.fn(async (_b: string, _k: string, s: AsyncIterable<unknown> | Buffer) => {
        if (Symbol.asyncIterator in (s as object))
          for await (const _chunk of s as AsyncIterable<unknown>);
        return {};
      }),
      getObject: jest.fn(),
      removeIncompleteUpload: jest.fn().mockResolvedValue(undefined),
    };
    clients.push(client);
    return client;
  }),
}));

import { STORE_PART_BYTES, StorageService } from './storage.service';

process.env.GARAGE_ACCESS_KEY_ID = 'k';
process.env.GARAGE_SECRET_ACCESS_KEY = 's';

let dir: string;
beforeEach(() => {
  created.length = 0;
  clients.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-spec-'));
});
afterEach(() => fs.removeSync(dir));

const quiet = (svc: StorageService) => {
  (svc as unknown as { logger: unknown }).logger = { error: () => {}, log: () => {} };
  return svc;
};

describe('the two clients', () => {
  it('keeps the default part size for the general client and 5 MiB for the streaming one only', () => {
    new StorageService();
    expect(created).toHaveLength(2);
    expect(created[0].partSize).toBeUndefined();
    expect(created[1].partSize).toBe(STORE_PART_BYTES);
  });

  it('put() goes through the general client', async () => {
    const svc = new StorageService();
    await svc.put('a', Buffer.alloc(10), 10);
    expect(clients[0].putObject).toHaveBeenCalledTimes(1);
    expect(clients[1].putObject).not.toHaveBeenCalled();
  });
});

describe('putFileStream', () => {
  it('streams the file through the 5 MiB client with its exact size', async () => {
    const file = path.join(dir, 'f.bin');
    await fs.writeFile(file, Buffer.alloc(100));
    await new StorageService().putFileStream('obj', file, 100);
    expect(clients[1].putObject).toHaveBeenCalledWith(
      'canari-media',
      'obj',
      expect.anything(),
      100,
      expect.anything()
    );
    expect(clients[1].removeIncompleteUpload).not.toHaveBeenCalled();
  });

  it('on failure destroys the read stream, removes the incomplete upload and rethrows', async () => {
    const file = path.join(dir, 'f.bin');
    await fs.writeFile(file, Buffer.alloc(100));
    const svc = quiet(new StorageService());
    let source: { destroyed: boolean; closed: boolean } | undefined;
    clients[1].putObject.mockImplementationOnce(
      async (_b: string, _k: string, s: { destroyed: boolean; closed: boolean }) => {
        source = s;
        throw new Error('part 3 refused');
      }
    );
    await expect(svc.putFileStream('obj', file, 100)).rejects.toThrow('part 3 refused');
    expect(source?.destroyed).toBe(true);
    while (!source?.closed) await new Promise((r) => setImmediate(r));
    expect(clients[1].removeIncompleteUpload).toHaveBeenCalledWith('canari-media', 'obj');
  });

  it('still rethrows the ORIGINAL error when the cleanup itself fails', async () => {
    const file = path.join(dir, 'f.bin');
    await fs.writeFile(file, Buffer.alloc(10));
    const svc = quiet(new StorageService());
    let source: { closed: boolean } | undefined;
    clients[1].putObject.mockImplementationOnce(
      async (_b: string, _k: string, s: { closed: boolean }) => {
        source = s;
        throw new Error('boom');
      }
    );
    clients[1].removeIncompleteUpload.mockRejectedValueOnce(new Error('abort failed'));
    await expect(svc.putFileStream('obj', file, 10)).rejects.toThrow('boom');
    while (!source?.closed) await new Promise((r) => setImmediate(r));
  });
});

describe('putConcatenated', () => {
  const KEYS = ['upload-staging/s/0-a', 'upload-staging/s/1-b'];

  /** A staged part that yields one chunk and then stays open: a download that never ends. */
  const hanging = () => {
    const r = new Readable({ read() {} });
    r.push(Buffer.alloc(4));
    return r;
  };

  afterEach(() => {
    delete process.env.MEDIA_STORE_STALL_MS;
  });

  it('concatenates the staged parts in order through the 5 MiB client', async () => {
    const svc = quiet(new StorageService());
    clients[0].getObject.mockImplementation(async (_b: string, key: string) =>
      Readable.from([Buffer.from(key.endsWith('a') ? 'AA' : 'BB')])
    );
    const seen: string[] = [];
    clients[1].putObject.mockImplementationOnce(
      async (_b: string, _k: string, source: AsyncIterable<Buffer>) => {
        for await (const chunk of source) seen.push(chunk.toString());
      }
    );
    await svc.putConcatenated('obj', KEYS, 4);
    expect(seen.join('')).toBe('AABB');
  });

  it('on a store failure destroys the staged part still being downloaded, and removes the incomplete upload', async () => {
    const svc = quiet(new StorageService());
    const parts: Readable[] = [];
    clients[0].getObject.mockImplementation(async () => {
      const part = hanging();
      parts.push(part);
      return part;
    });
    clients[1].putObject.mockImplementationOnce(
      async (_b: string, _k: string, source: AsyncIterable<Buffer>) => {
        for await (const _chunk of source) throw new Error('part 1 refused');
      }
    );
    await expect(svc.putConcatenated('obj', KEYS, 8)).rejects.toThrow('part 1 refused');
    expect(parts).toHaveLength(1);
    expect(parts[0].destroyed).toBe(true);
    expect(clients[1].removeIncompleteUpload).toHaveBeenCalledWith('canari-media', 'obj');
  });

  it('a download that goes silent ends the concatenation with an error instead of hanging for ever', async () => {
    process.env.MEDIA_STORE_STALL_MS = '30';
    const svc = quiet(new StorageService());
    const parts: Readable[] = [];
    clients[0].getObject.mockImplementation(async () => {
      const part = hanging();
      parts.push(part);
      return part;
    });
    clients[1].putObject.mockImplementationOnce(
      async (_b: string, _k: string, source: AsyncIterable<Buffer>) => {
        for await (const _chunk of source);
      }
    );
    await expect(svc.putConcatenated('obj', KEYS, 8)).rejects.toThrow('stalled');
    expect(parts[0].destroyed).toBe(true);
  });
});

describe('putConcatenated, a destination PUT that hangs', () => {
  afterEach(() => {
    delete process.env.MEDIA_STORE_STALL_MS;
  });

  it('fails with a stall error even though the stuck PUT never settles, and cleans up', async () => {
    process.env.MEDIA_STORE_STALL_MS = '30';
    const svc = quiet(new StorageService());
    clients[0].getObject.mockImplementation(async () => Readable.from([Buffer.alloc(4)]));
    // The S3 client took the first chunk and is stuck mid-PUT: it pulls nothing more and ignores
    // the destroyed source - a promise that never settles.
    clients[1].putObject.mockImplementationOnce(
      async (_b: string, _k: string, source: AsyncIterable<Buffer>) => {
        await source[Symbol.asyncIterator]().next();
        await new Promise(() => undefined);
      }
    );
    await expect(
      svc.putConcatenated('obj', ['upload-staging/s/0-a', 'upload-staging/s/1-b'], 8)
    ).rejects.toThrow('stalled');
    expect(clients[1].removeIncompleteUpload).toHaveBeenCalledWith('canari-media', 'obj');
  });
});

describe('the live segment prefix (live replays WP-R3, D2)', () => {
  it('is refused by put() and putFileStream(): live segments never enter the backed-up store', async () => {
    const file = path.join(dir, 'f.bin');
    await fs.writeFile(file, Buffer.alloc(10));
    const svc = new StorageService();
    const key = 'live/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';
    await expect(svc.put(key, Buffer.alloc(10), 10)).rejects.toThrow(/live segment store/);
    await expect(svc.putFileStream(key, file, 10)).rejects.toThrow(/live segment store/);
    expect(clients[0].putObject).not.toHaveBeenCalled();
    expect(clients[1].putObject).not.toHaveBeenCalled();
    await svc.put('lively-but-not-a-live-key', Buffer.alloc(10), 10);
    expect(clients[0].putObject).toHaveBeenCalledTimes(1);
  });
});
