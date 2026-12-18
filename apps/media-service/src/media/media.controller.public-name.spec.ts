/// <reference types="jest" />

import type { Request, Response } from 'express';
import { NotFoundException } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { parsePublicAssetName, trueExtensionOf } from './public-asset-name';

/**
 * A public image answers under its bare id (old address) AND its true name, from one object; a wrong
 * extension is redirected to the true one; nothing else is read as an extension.
 */
function build(contentType: string | null) {
  const svc = Object.create(MediaService.prototype) as MediaService;
  const asked: string[] = [];
  svc.downloadPublic = jest.fn((id: string) => {
    asked.push(id);
    return Promise.resolve(
      contentType
        ? { status: 'ok' as const, data: Buffer.from('x'), contentType }
        : { status: 'not_found' as const }
    );
  });
  return { asked, controller: new MediaController(svc, {} as never, {} as never) };
}

function reply() {
  const headers: Record<string, unknown> = {};
  const res = {
    setHeader: (k: string, v: unknown) => (headers[k] = v),
    send: jest.fn(),
    redirect: jest.fn(),
  };
  return { res: res as unknown as Response, raw: res, headers };
}

const ID = '11111111-1111-4111-8111-111111111111';
const req = (name: string) =>
  ({ originalUrl: `/api/media/public/${name}?v=3` }) as unknown as Request;

describe('GET public/:id - the true name of a public image', () => {
  it('reads only real image extensions', () => {
    expect(parsePublicAssetName(`${ID}.webp`)).toEqual({ id: ID, extension: 'webp' });
    expect(parsePublicAssetName(`${ID}.JPEG`)).toEqual({ id: ID, extension: 'jpg' });
    expect(parsePublicAssetName(ID)).toEqual({ id: ID, extension: null });
    expect(parsePublicAssetName(`${ID}.json`)).toEqual({ id: `${ID}.json`, extension: null });
    expect(trueExtensionOf('image/jpeg')).toBe('jpg');
    expect(trueExtensionOf('application/octet-stream')).toBeNull();
  });

  it('serves the bare and the true address from the same object with the same headers', async () => {
    const bare = reply();
    const named = reply();
    const { controller, asked } = build('image/webp');
    await controller.downloadPublic(ID, req(ID), bare.res);
    await controller.downloadPublic(`${ID}.webp`, req(`${ID}.webp`), named.res);
    expect(asked).toEqual([ID, ID]);
    expect(named.headers).toEqual(bare.headers);
    expect(named.raw.redirect).not.toHaveBeenCalled();
  });

  it('redirects a wrong extension to the true name, keeping nothing else', async () => {
    const r = reply();
    const { controller } = build('image/jpeg');
    await controller.downloadPublic(`${ID}.webp`, req(`${ID}.webp`), r.res);
    expect(r.raw.redirect).toHaveBeenCalledWith(301, `/api/media/public/${ID}.jpg?v=3`);
    expect(r.raw.send).not.toHaveBeenCalled();
  });

  it('redirects from a fixed prefix: a trailing slash or an upper-case extension cannot loop', async () => {
    // The router hands the handler the segment WITHOUT its trailing slash; the request URL keeps it.
    for (const [asked, url] of [
      [`${ID}.webp`, `${ID}.webp/`],
      [`${ID}.WEBP`, `${ID}.WEBP`],
    ]) {
      const r = reply();
      const { controller } = build('image/png');
      await controller.downloadPublic(asked, req(url), r.res);
      expect(r.raw.redirect).toHaveBeenCalledWith(301, `/api/media/public/${ID}.png?v=3`);
      expect(r.headers['Cache-Control']).toMatch(/immutable/);
    }
  });

  it('is a 404 for an absent object, whatever the name', async () => {
    const { controller } = build(null);
    await expect(
      controller.downloadPublic(`${ID}.webp`, req(`${ID}.webp`), reply().res)
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
