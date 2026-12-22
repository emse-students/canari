// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { readJsonBody } from './readJsonBody';

describe('readJsonBody', () => {
  it('reads a JSON body', async () => {
    const res = new Response(JSON.stringify({ code: 'X' }), { status: 400 });
    expect(await readJsonBody<{ code: string }>(res, 'test')).toEqual({ code: 'X' });
  });

  it('answers null for a body that is not JSON, and says why at debug', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const res = new Response('<html>bad gateway</html>', { status: 502 });
    expect(await readJsonBody(res, 'test')).toBeNull();
    expect(debug.mock.calls.some((c) => String(c[0]).includes('502'))).toBe(true);
    debug.mockRestore();
  });

  it('answers null for an empty body', async () => {
    expect(await readJsonBody(new Response('', { status: 400 }), 'test')).toBeNull();
  });
});
