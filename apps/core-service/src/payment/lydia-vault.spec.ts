import { Logger } from '@nestjs/common';
import axios from 'axios';
import { LydiaVault } from './lydia-vault';

jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
const get = jest.fn();
const post = jest.fn();
const http = { get, post };
(axios.get as unknown) = get;
(axios.post as unknown) = post;

const OLD = { ...process.env };
const notFound = Object.assign(new Error('Request failed with status code 404'), {
  response: { status: 404 },
});

beforeEach(() => {
  process.env.INTERNAL_SECRET = 'test-secret';
  process.env.LYDIA_PROVIDER_TOKEN = 'env-pub';
  process.env.LYDIA_PROVIDER_PRIVATE_TOKEN = 'env-priv';
  for (const m of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  process.env = { ...OLD };
  jest.restoreAllMocks();
  get.mockReset();
  post.mockReset();
});

describe('LydiaVault.healedProviderPair - the seed rests on a vault ANSWER, never a boot call', () => {
  it('a 404 from an old replica is not "empty": it throws, seeds nothing, and the next read seeds', async () => {
    const vault = new LydiaVault();
    http.get.mockRejectedValueOnce(notFound);
    await expect(vault.healedProviderPair()).rejects.toMatchObject({ response: { status: 404 } });
    expect(post).not.toHaveBeenCalled();

    // The new replica is up: it answers empty, the pair is seeded, and the caller gets it.
    http.get.mockResolvedValueOnce({ data: { providerToken: null, providerPrivateToken: null } });
    http.post.mockResolvedValueOnce({ data: { written: true } });
    await expect(vault.healedProviderPair()).resolves.toEqual({
      providerToken: 'env-pub',
      providerPrivateToken: 'env-priv',
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({
      publicToken: 'env-pub',
      privateToken: 'env-priv',
      actor: 'seed',
    });
  });

  it('a transport failure throws and seeds nothing', async () => {
    const vault = new LydiaVault();
    http.get.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(vault.healedProviderPair()).rejects.toThrow('ECONNRESET');
    expect(post).not.toHaveBeenCalled();
  });

  it('a held vault is never overwritten: the held pair is returned and nothing is posted', async () => {
    const vault = new LydiaVault();
    http.get.mockResolvedValueOnce({
      data: { providerToken: 'held-pub', providerPrivateToken: 'held-priv' },
    });
    await expect(vault.healedProviderPair()).resolves.toEqual({
      providerToken: 'held-pub',
      providerPrivateToken: 'held-priv',
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('a pair pasted between the read and the seed wins: the vault refuses, the held pair is read back', async () => {
    const vault = new LydiaVault();
    http.get
      .mockResolvedValueOnce({ data: { providerToken: null, providerPrivateToken: null } })
      .mockResolvedValueOnce({ data: { providerToken: 'admin-pub', providerPrivateToken: null } });
    http.post.mockResolvedValueOnce({ data: { written: false } });
    await expect(vault.healedProviderPair()).resolves.toEqual({
      providerToken: 'admin-pub',
      providerPrivateToken: null,
    });
  });

  it('an empty vault with no environment pair seeds nothing and returns empty', async () => {
    delete process.env.LYDIA_PROVIDER_TOKEN;
    const vault = new LydiaVault();
    http.get.mockResolvedValueOnce({ data: { providerToken: null, providerPrivateToken: null } });
    await expect(vault.healedProviderPair()).resolves.toEqual({
      providerToken: null,
      providerPrivateToken: null,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('N parallel readers on an empty vault: ONE accusing line, and every caller gets the held pair', async () => {
    const vault = new LydiaVault();
    const error = jest.spyOn(Logger.prototype, 'error');
    const empty = { data: { providerToken: null, providerPrivateToken: null } };
    const heldPair = { data: { providerToken: 'env-pub', providerPrivateToken: 'env-priv' } };
    get.mockImplementation(async () => (post.mock.calls.length === 0 ? empty : heldPair));
    post
      .mockResolvedValueOnce({ data: { written: true } })
      .mockResolvedValue({ data: { written: false } });
    const results = await Promise.all(Array.from({ length: 5 }, () => vault.healedProviderPair()));
    for (const r of results) expect(r.providerToken).toBe('env-pub');
    const accusing = error.mock.calls.filter((c) => String(c[0]).includes('legacy environment'));
    expect(accusing).toHaveLength(1);
  });

  it('a private-only vault refuses the seed once: no re-seed and no repeated ERROR', async () => {
    const vault = new LydiaVault();
    const error = jest.spyOn(Logger.prototype, 'error');
    get.mockResolvedValue({ data: { providerToken: null, providerPrivateToken: 'admin-priv' } });
    post.mockResolvedValue({ data: { written: false } });
    for (let i = 0; i < 4; i++) {
      await expect(vault.healedProviderPair()).resolves.toMatchObject({ providerToken: null });
    }
    expect(post).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);

    // The admin pastes the public token: the latch clears on the read that shows it.
    get.mockResolvedValue({
      data: { providerToken: 'admin-pub', providerPrivateToken: 'admin-priv' },
    });
    await expect(vault.healedProviderPair()).resolves.toMatchObject({ providerToken: 'admin-pub' });
  });
});
