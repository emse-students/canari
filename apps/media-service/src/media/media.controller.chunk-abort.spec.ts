/// <reference types="jest" />

/**
 * The chunk routes' owner checks as the CONTROLLER serves them: `DELETE upload/chunk/:id` answers
 * 204 for its opener and 403 for another member, and `POST upload/chunk/:id` refuses a member who is
 * not the opener (WP-OFF-8 review 4). A real JWT, a real session service over the memory session
 * store and an in-memory object store.
 */
import * as crypto from 'crypto';
import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';

process.env.JWT_SECRET = 'test-secret';
const SECRET = process.env.JWT_SECRET;

// Loaded AFTER the env above, as the session service spec does.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MediaController } = require('./media.controller') as typeof import('./media.controller');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MediaService } = require('./media.service') as typeof import('./media.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { UploadSessionService } =
  require('./upload-session.service') as typeof import('./upload-session.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { memoryIndex } = require('./media-index-memory') as typeof import('./media-index-memory');

function token(sub: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub, exp: 4_000_000_000 });
  const sig = crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
const req = (sub: string) =>
  ({ headers: { authorization: `Bearer ${token(sub)}` } }) as unknown as Request;

function build() {
  const objects = new Map<string, Buffer>();
  const media = Object.create(MediaService.prototype) as InstanceType<typeof MediaService>;
  const meta = memoryIndex();
  Object.assign(media, {
    meta,
    logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
  });
  const storage = {
    putStagedPart: async (key: string, data: Buffer) => void objects.set(key, Buffer.from(data)),
    deleteStaged: async (keys: string[]) => {
      for (const k of keys) objects.delete(k);
    },
    listObjects: async (prefix = '') =>
      [...objects.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((id) => ({ id, size: 0, lastModifiedMs: 0 })),
  };
  const sessions = new UploadSessionService(media, storage as never, meta as never);
  (sessions as unknown as { logger: unknown }).logger = {
    log: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
  };
  const controller = new MediaController(media, sessions, {} as never);
  return { sessions, controller, objects };
}

describe('DELETE upload/chunk/:id', () => {
  it('is declared as a 204', () => {
    expect(
      Reflect.getMetadata(
        '__httpCode__',
        Object.getOwnPropertyDescriptor(MediaController.prototype, 'abortChunkedUpload')?.value
      )
    ).toBe(204);
  });

  it('the opener gets a void answer and the staging is gone; a repeat is also fine', async () => {
    const { sessions, controller, objects } = build();
    const id = await sessions.chunkInit('alice', undefined, undefined, 1e8, undefined);
    await sessions.chunkAppend('alice', id, Buffer.from('abc'), 1e8);
    expect(objects.size).toBe(1);
    await expect(controller.abortChunkedUpload(id, req('alice'))).resolves.toBeUndefined();
    expect(objects.size).toBe(0);
    await expect(controller.abortChunkedUpload(id, req('alice'))).resolves.toBeUndefined();
  });

  it('another member gets a 403 and the staging stays', async () => {
    const { sessions, controller, objects } = build();
    const id = await sessions.chunkInit('alice', undefined, undefined, 1e8, undefined);
    await sessions.chunkAppend('alice', id, Buffer.from('abc'), 1e8);
    await expect(controller.abortChunkedUpload(id, req('mallory'))).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(objects.size).toBe(1);
  });
});

describe('POST upload/chunk/:id', () => {
  // The ceiling is the platform setting, read per request through the relay (media-limit.ts).
  const realFetch = global.fetch;
  beforeEach(() => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ maxMb: 200 }) });
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  const file = { buffer: Buffer.from('abc'), mimetype: 'application/octet-stream', size: 3 };

  it('another member gets a 403 and nothing is appended', async () => {
    const { sessions, controller, objects } = build();
    const id = await sessions.chunkInit('alice', undefined, undefined, 1e8, undefined);
    await expect(controller.appendChunk(id, file, req('mallory'))).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(objects.size).toBe(0);
  });

  it('the opener appends', async () => {
    const { sessions, controller, objects } = build();
    const id = await sessions.chunkInit('alice', undefined, undefined, 1e8, undefined);
    await expect(controller.appendChunk(id, file, req('alice'))).resolves.toEqual({ ok: true });
    expect(objects.size).toBe(1);
  });
});
