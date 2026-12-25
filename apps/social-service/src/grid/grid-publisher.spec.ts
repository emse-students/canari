import { Logger } from '@nestjs/common';
import { GRID_PUSH_FAILED, GridPublisher } from './grid-publisher';
import type { Grid } from './grid';

const GRID: Grid = {
  campuses: [{ slug: 'gardanne', label: 'Gardanne' }],
  formations: [{ slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] }],
};

function answer(status: number, body: unknown) {
  return jest.spyOn(global, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  );
}

describe('GridPublisher', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('sends the public payload to core-service and reports a push', async () => {
    const spy = answer(200, { pushed: true });
    await expect(new GridPublisher().publish(GRID)).resolves.toEqual({ pushed: true });
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('internal/miconnect/campus-grid');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual(GRID);
  });

  it('reports pushed:false on the dev estate, which never writes', async () => {
    answer(200, { pushed: false, reason: 'dev_estate' });
    await expect(new GridPublisher().publish(GRID)).resolves.toEqual({ pushed: false });
  });

  it.each([
    [503, { code: 'GRID_PUSH_NOT_CONFIGURED' }, 'not_configured'],
    [502, { code: 'GRID_PUSH_UPSTREAM', refusal: 'malformed' }, 'refused'],
    [400, { code: 'GRID_PUSH_INVALID' }, 'invalid'],
    [502, { code: 'GRID_PUSH_UPSTREAM' }, 'upstream'],
    [500, null, 'upstream'],
  ])('maps core %i %j to the typed 502 reason %s', async (status, body, reason) => {
    answer(status, body);
    await expect(new GridPublisher().publish(GRID)).rejects.toMatchObject({
      status: 502,
      response: { code: GRID_PUSH_FAILED, reason },
    });
  });

  it('is unreachable when core-service does not answer, and logs it', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(new GridPublisher().publish(GRID)).rejects.toMatchObject({
      response: { code: GRID_PUSH_FAILED, reason: 'unreachable' },
    });
    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('did not answer'));
  });
});
