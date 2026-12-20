// @vitest-environment happy-dom
/**
 * A VERSIONED AVATAR ADDRESS, END TO END ON THE CLIENT (presence answer -> URL -> pool lifetime).
 *
 * The presence answer carries the version each photo is on; the avatar URL names it, and the server
 * serves a proven version as immutable for a year. What this file pins is the client's half of "never
 * an old photo for ever": the version is learned from the SAME presence request (no extra one), it
 * leaves with the face's bytes, and a changed or removed photo is therefore a new address or none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetchMock = vi.fn<(url: string) => Promise<Response>>();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (url: string) => apiFetchMock(url) }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
vi.mock('./avatarMirror', () => ({ mirrorAvatarToNative: vi.fn(async () => {}) }));

const { resolveUserAvatarDisplay, releaseUserAvatarDisplay, AVATAR_WARM_MS } =
  await import('./userAvatarCache');
const { setAvatarToken } = await import('./avatarUrl');
const { forgetReaderCaches } = await import('./sharedCache');

const V1 = '769b206a3f59eae2';
const V2 = '0123456789abcdef';

function presence(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

let user = 0;
const nextUser = (): string => `ver-user-${++user}`;
let fetchSpy: ReturnType<typeof vi.fn>;
const askedUrls = (): string[] => fetchSpy.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  apiFetchMock.mockReset();
  forgetReaderCaches();
  setAvatarToken(null);
  fetchSpy = vi.fn(async () => new Response(new Blob(['img']), { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  let n = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => `blob:${++n}`, revokeObjectURL: () => {} })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a versioned avatar address', () => {
  it('names the version the presence answer stated, with no request beyond the presence one', async () => {
    const id = nextUser();
    apiFetchMock.mockResolvedValue(presence({ withPhoto: [id], versions: { [id]: V1 } }));

    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(askedUrls()).toHaveLength(1);
    expect(askedUrls()[0]).toContain(`v=${V1}`);
  });

  it("keeps today's address when the server states no version (an older core or gallery)", async () => {
    const id = nextUser();
    apiFetchMock.mockResolvedValue(presence({ withPhoto: [id] }));

    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);

    expect(askedUrls()[0]).not.toContain('v=');
  });

  it('never lets a malformed version reach the address', async () => {
    const id = nextUser();
    apiFetchMock.mockResolvedValue(presence({ withPhoto: [id], versions: { [id]: '../../x' } }));

    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);

    expect(askedUrls()[0]).not.toContain('v=');
    expect(askedUrls()[0]).not.toContain('..');
  });

  it('a CHANGED photo is a new address: the version leaves with the bytes, presence is asked again', async () => {
    vi.useFakeTimers();
    const id = nextUser();
    apiFetchMock.mockResolvedValueOnce(presence({ withPhoto: [id], versions: { [id]: V1 } }));
    apiFetchMock.mockResolvedValueOnce(presence({ withPhoto: [id], versions: { [id]: V2 } }));

    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);
    vi.advanceTimersByTime(AVATAR_WARM_MS + 1);
    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);

    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(askedUrls()[0]).toContain(`v=${V1}`);
    expect(askedUrls()[1]).toContain(`v=${V2}`);
  });

  it('an eviction while another face is mid-flight re-asks presence for the evicted one, never joining the older answer', async () => {
    vi.useFakeTimers();
    const id = nextUser();
    const other = nextUser();
    apiFetchMock.mockResolvedValueOnce(presence({ withPhoto: [id], versions: { [id]: V1 } }));
    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);

    // Another face's presence request is on the wire and unanswered when the first face is evicted.
    let answerOther: (r: Response) => void = () => {};
    apiFetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (answerOther = r)));
    const otherLoad = resolveUserAvatarDisplay(other);
    await vi.advanceTimersByTimeAsync(AVATAR_WARM_MS + 1);

    // THE BATCH GATE (utils/batchGate.ts) holds ONE presence round on the wire: the evicted face's
    // re-ask queues behind the other face's round and leaves, as its own request, the moment that
    // round's head lands. The invariant is unchanged - it asks again and never joins the older
    // answer - only the old microtask window's "a second request while the first is unanswered" went.
    apiFetchMock.mockResolvedValueOnce(presence({ withPhoto: [id], versions: { [id]: V2 } }));
    const reload = resolveUserAvatarDisplay(id);
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    answerOther(presence({ withPhoto: [] }));
    await otherLoad;
    await reload;
    releaseUserAvatarDisplay(id);

    expect(apiFetchMock).toHaveBeenCalledTimes(3);
    expect(String(apiFetchMock.mock.calls[2][0])).toContain(id);
    expect(askedUrls().at(-1)).toContain(`v=${V2}`);
  });

  it('a REMOVED photo asks nobody for an image, and leaves no version behind', async () => {
    vi.useFakeTimers();
    const id = nextUser();
    apiFetchMock.mockResolvedValueOnce(presence({ withPhoto: [id], versions: { [id]: V1 } }));
    apiFetchMock.mockResolvedValueOnce(presence({ withPhoto: [] }));

    await resolveUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);
    vi.advanceTimersByTime(AVATAR_WARM_MS + 1);
    expect(await resolveUserAvatarDisplay(id)).toEqual({ kind: 'none' });

    expect(askedUrls()).toHaveLength(1);
  });

  it('a face still on screen is not asked again (the warm window bounds idle faces only)', async () => {
    vi.useFakeTimers();
    const id = nextUser();
    apiFetchMock.mockResolvedValue(presence({ withPhoto: [id], versions: { [id]: V1 } }));

    await resolveUserAvatarDisplay(id);
    vi.advanceTimersByTime(AVATAR_WARM_MS * 5);
    await resolveUserAvatarDisplay(id);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(askedUrls()).toHaveLength(1);
    releaseUserAvatarDisplay(id);
    releaseUserAvatarDisplay(id);
  });
});
