/// <reference types="jest" />

/**
 * THE UPLOAD CEILING IS THE PLATFORM SETTING, ENFORCED PER REQUEST (owner, 2026-12-14): the same
 * 100 MB file is accepted at 200 and refused at 50, with no restart; `GET /media/limits` publishes
 * the value in force; and when the setting cannot be read the upload is refused (503), never bounded
 * by a guess.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Logger, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';

import { SINGLE_REQUEST_MAX_BYTES, SingleRequestBodyGuard } from './single-request-limit';

process.env.JWT_SECRET = 'test-secret';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MediaController } = require('./media.controller') as typeof import('./media.controller');

function token(sub: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub, exp: 4_000_000_000 });
  const sig = crypto
    .createHmac('sha256', 'test-secret')
    .update(`${head}.${body}`)
    .digest('base64url');
  return `${head}.${body}.${sig}`;
}
const req = { headers: { authorization: `Bearer ${token('alice')}` } } as unknown as Request;

const MIB = 1024 * 1024;
const realFetch = global.fetch;
const platformHolds = (maxMb: number) =>
  (global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => ({ maxMb }) }));

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  global.fetch = realFetch;
  warn.mockRestore();
});

describe('the upload ceiling', () => {
  const build = () => {
    const stored = jest.fn().mockResolvedValue('media-id');
    const media = { upload: stored } as never;
    return { controller: new MediaController(media, {} as never, {} as never), stored };
  };
  const file = (size: number) => ({
    buffer: Buffer.alloc(0),
    mimetype: 'application/octet-stream',
    size,
  });

  it('GET /media/limits answers the platform value, whatever it is', async () => {
    const { controller } = build();
    platformHolds(200);
    await expect(controller.limits()).resolves.toEqual({ maxBytes: 200 * MIB });
    platformHolds(50);
    await expect(controller.limits()).resolves.toEqual({ maxBytes: 50 * MIB });
  });

  it('refuses a file over the ceiling in force with a 413 naming it, and accepts one under it', async () => {
    const { controller } = build();
    platformHolds(50);
    await expect(controller.upload(file(60 * MIB), {}, req)).rejects.toBeInstanceOf(
      PayloadTooLargeException
    );
    await expect(controller.upload(file(60 * MIB), {}, req)).rejects.toThrow(
      `${50 * MIB} bytes max`
    );
    // The same file, once the platform setting moves: no restart.
    platformHolds(200);
    await expect(controller.upload(file(60 * MIB), {}, req)).resolves.toEqual({
      mediaId: 'media-id',
    });
  });

  it('refuses an upload, and publishes no limit, while the setting cannot be read', async () => {
    const { controller, stored } = build();
    global.fetch = jest.fn().mockRejectedValue(new Error('relay down'));
    await expect(controller.upload(file(1), {}, req)).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
    await expect(controller.limits()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(stored).not.toHaveBeenCalled();
  });
});

describe('the single-request bound', () => {
  const root = path.join(__dirname, '..', '..', '..', '..');

  it('is at or below the nginx body limit, and above what the client sends in one request', () => {
    const dockerfile = fs.readFileSync(
      path.join(root, 'infrastructure', 'local', 'Dockerfile.frontend'),
      'utf8'
    );
    const nginxMb = Number(/client_max_body_size (\d+)m;/.exec(dockerfile)?.[1]);
    expect(nginxMb).toBeGreaterThan(0);
    expect(SINGLE_REQUEST_MAX_BYTES).toBeLessThanOrEqual(nginxMb * MIB);
    // The client's MEDIA_REQUEST_BODY_BUDGET_BYTES (8 MiB) plus the encryption envelope.
    expect(SINGLE_REQUEST_MAX_BYTES).toBeGreaterThanOrEqual(8 * MIB + 64 * 1024);
  });

  it('arms the single-shot route with it (not with the platform ceiling) and the guard', () => {
    const source = fs.readFileSync(path.join(__dirname, 'media.controller.ts'), 'utf8');
    expect(source).toMatch(
      /@UseGuards\(SingleRequestBodyGuard\)\s+@UseInterceptors\(\s+FileInterceptor\('file', \{\s+limits: \{ fileSize: SINGLE_REQUEST_MAX_BYTES \}/
    );
  });

  it('refuses a declared Content-Length over the bound before multer buffers, and logs it', () => {
    const guard = new SingleRequestBodyGuard();
    const ctx = (length: string | undefined) =>
      ({
        switchToHttp: () => ({ getRequest: () => ({ headers: { 'content-length': length } }) }),
      }) as never;
    expect(guard.canActivate(ctx(String(8 * MIB)))).toBe(true);
    expect(guard.canActivate(ctx(undefined))).toBe(true);
    expect(() => guard.canActivate(ctx(String(200 * MIB)))).toThrow(PayloadTooLargeException);
    expect(warn).toHaveBeenCalled();
  });

  it('answers 413 when multer rejected the body (no file reached the handler)', async () => {
    const stored = jest.fn();
    const controller = new MediaController({ upload: stored } as never, {} as never, {} as never);
    platformHolds(200);
    await expect(controller.upload(undefined, {}, req)).rejects.toBeInstanceOf(
      PayloadTooLargeException
    );
    expect(stored).not.toHaveBeenCalled();
  });
});
