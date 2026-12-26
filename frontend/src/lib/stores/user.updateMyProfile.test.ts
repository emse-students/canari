import { describe, expect, it, vi } from 'vitest';

/**
 * A REFUSED PROFILE WRITE IS TYPED. `updateMyProfile` throws an `ApiRefusalError` carrying the status,
 * so the owed-writes base can tell a verdict (400, dropped) from a server that is down (503, kept).
 */
let answer = 200;
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: async () =>
    answer === 200
      ? new Response(JSON.stringify({ id: 'u1', bio: 'b' }), { status: 200 })
      : new Response(JSON.stringify({ message: 'no' }), { status: answer }),
}));

const { updateMyProfile } = await import('./user');
const { ApiRefusalError } = await import('$lib/utils/apiRefusalError');

describe('updateMyProfile', () => {
  it('returns the row the server wrote', async () => {
    answer = 200;
    await expect(updateMyProfile({ bio: 'b' })).resolves.toMatchObject({ id: 'u1' });
  });

  it('throws a typed refusal carrying the status', async () => {
    answer = 400;
    const error = await updateMyProfile({ bio: 'x' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRefusalError);
    expect((error as InstanceType<typeof ApiRefusalError>).status).toBe(400);
  });
});
