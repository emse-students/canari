/// <reference types="jest" />
import { of, throwError } from 'rxjs';
import { AxiosError } from 'axios';
import {
  FormItemImagesService,
  QUESTION_IMAGE_COPY_MAX_BYTES,
  QuestionImageUnavailableError,
} from './form-item-images.service';

/** What a duplicate reads of a question image: bounded, and typed when the image itself is the problem. */
describe('FormItemImagesService.fetchPublic', () => {
  const ID = '55555555-5555-4555-8555-555555555555';
  const serviceWith = (get: jest.Mock) => new FormItemImagesService({ get } as any, {} as any);

  it('reads the bytes and type under an explicit size bound', async () => {
    const get = jest.fn(() =>
      of({ data: new Uint8Array([1, 2]).buffer, headers: { 'content-type': 'image/png' } })
    );
    const out = await serviceWith(get).fetchPublic(ID);
    expect(out.mimetype).toBe('image/png');
    expect(out.buffer.length).toBe(2);
    expect((get.mock.calls[0] as unknown[])[1]).toMatchObject({
      maxContentLength: QUESTION_IMAGE_COPY_MAX_BYTES,
    });
  });

  it('types a gone image, a non-image and an oversize one as unavailable', async () => {
    const gone = new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 404,
    } as any);
    await expect(
      serviceWith(jest.fn(() => throwError(() => gone))).fetchPublic(ID)
    ).rejects.toBeInstanceOf(QuestionImageUnavailableError);
    const big = new AxiosError('maxContentLength size exceeded', 'ERR_BAD_RESPONSE');
    await expect(
      serviceWith(jest.fn(() => throwError(() => big))).fetchPublic(ID)
    ).rejects.toBeInstanceOf(QuestionImageUnavailableError);
    const html = jest.fn(() =>
      of({ data: new ArrayBuffer(1), headers: { 'content-type': 'text/html' } })
    );
    await expect(serviceWith(html).fetchPublic(ID)).rejects.toBeInstanceOf(
      QuestionImageUnavailableError
    );
  });

  it('lets a media service that is down through as it is, worth a retry', async () => {
    const down = new AxiosError('refused', 'ECONNREFUSED');
    await expect(serviceWith(jest.fn(() => throwError(() => down))).fetchPublic(ID)).rejects.toBe(
      down
    );
  });
});
