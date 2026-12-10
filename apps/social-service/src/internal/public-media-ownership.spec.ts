import { ServiceUnavailableException } from '@nestjs/common';
import { refusedPublicMediaOf } from './public-media-ownership';

const answer = (status: number, body: unknown) =>
  jest.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('refusedPublicMediaOf', () => {
  const saved = global.fetch;
  afterEach(() => {
    global.fetch = saved;
  });

  it('returns the ids the caller does not own, asking with the caller as owner', async () => {
    const f = answer(200, { owned: ['a'], refused: ['b'] });
    global.fetch = f;
    expect(await refusedPublicMediaOf(['a', 'b', 'b'], 'u1')).toEqual(['b']);
    const body = JSON.parse(String((f as jest.Mock).mock.calls[0][1].body));
    expect(body).toEqual({ mediaIds: ['a', 'b'], ownerId: 'u1' });
  });

  it.each([
    ['a non-2xx', () => answer(500, {})],
    ['a malformed body', () => answer(200, { nope: true })],
    [
      'a transport failure',
      () => jest.fn(async () => Promise.reject(new Error('down'))) as unknown as typeof fetch,
    ],
  ])('throws the retryable 503 on %s: a picture is never stored on trust', async (_n, make) => {
    global.fetch = make();
    await expect(refusedPublicMediaOf(['a'], 'u1')).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
  });
});
