// @vitest-environment happy-dom
/**
 * WHAT THE DEPOSITOR IS TOLD IS WHAT IS SENT: never signed when the page says anonymous, never "not sent"
 * when it may have been, never filed to somebody they kept out without being told.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import type { Filing } from '$lib/vss/deposit';
import { routeParams as session } from '../../../test/stubs/routePageStub.svelte';

vi.mock('$app/state', () => ({
  page: { params: { id: 's1' }, url: new URL('http://localhost/vss/s1') },
}));
const leaving = vi.hoisted(() => ({ message: (): string => '' }));
vi.mock('$lib/navigation/unsavedChanges', () => ({
  guardUnsavedChanges: (_dirty: () => boolean, message: () => string) =>
    (leaving.message = message),
}));
const served = vi.hoisted(() => ({ loadScheme: vi.fn() }));
vi.mock('$lib/vss/scheme', async (original) => ({
  ...(await original<typeof import('$lib/vss/scheme')>()),
  ...served,
}));
const deposit = vi.hoisted(() => ({ sealReport: vi.fn(), fileReport: vi.fn() }));
vi.mock('$lib/vss/deposit', async (original) => ({
  ...(await original<typeof import('$lib/vss/deposit')>()),
  ...deposit,
}));
const signAsMember = vi.hoisted(() => vi.fn());
vi.mock('$lib/vss/identity', () => ({
  canSignAsMember: () => session.current.member === 'yes',
  signAsMember,
}));
vi.mock('$lib/vss/engine', async (original) => ({
  ...(await original<typeof import('$lib/vss/engine')>()),
  vssEngine: async () => ({
    VssCode: { generate: () => ({ text: () => 'CODE', free: () => {} }) },
  }),
}));

import { VssError } from '$lib/vss/engine';
import Page from './+page.svelte';

const schemeOf = (accounts: string[], root = accounts[0]) => ({
  id: 's1',
  name: 'Dispositif',
  demonstration: true,
  people: accounts.map((account) => ({
    account,
    root: account === root,
    confirmed: true,
    devices: [{ id: `${account}-phone`, platform: 1 }],
  })),
  referents: {
    readers: (excluded: string[]) =>
      accounts.filter((account) => !excluded.includes(account)).map((a) => `${a}-phone`),
  },
  form: {
    hash: 'h',
    document: {
      names: { dom: 'Dominique', ana: 'Ana', bob: 'Bob' },
      welcome: 'Bienvenue',
      emergency: [],
      questions: [],
      acknowledgement: 'Merci',
    },
  },
});
const stale = () => new ApiRefusalError(409, 'broken-chain', 'refused');

let page: ReturnType<typeof mount>;
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((done) => setTimeout(done));
  flushSync();
};
const text = () => document.body.textContent ?? '';
async function press(label: string): Promise<void> {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label
  );
  if (!found) throw new Error(`no button ${label} in: ${text()}`);
  found.click();
  await settle();
}
async function flip(label: string): Promise<void> {
  const found = [...document.querySelectorAll<HTMLElement>('label, [role=switch]')].find(
    (e) => (e.textContent ?? '').includes(label) || e.getAttribute('aria-label') === label
  );
  const control = found?.matches('[role=switch]')
    ? found
    : found?.querySelector<HTMLElement>('input, [role=switch]');
  if (!control) throw new Error(`no switch ${label}`);
  control.click();
  await settle();
}
const toReaders = async () => {
  await press(m.vss_start());
  await press(m.vss_next());
};
const toCode = async () => {
  await press(m.vss_next());
  await flip(m.vss_code_kept());
};

beforeEach(async () => {
  vi.clearAllMocks();
  session.current = { member: 'no' };
  Element.prototype.scrollIntoView = () => {};
  served.loadScheme.mockResolvedValue(schemeOf(['dom', 'ana', 'bob']));
  deposit.sealReport.mockResolvedValue('sealed');
  deposit.fileReport.mockResolvedValue(undefined);
  signAsMember.mockResolvedValue({ account: 'me', device: 'd', signature: 's' });
  page = mount(Page, { target: document.body });
  await settle();
});

afterEach(async () => {
  await unmount(page);
  document.body.innerHTML = '';
});

describe('signing', () => {
  it('signs when asked, and says so before sending', async () => {
    session.current = { member: 'yes' };
    await toReaders();
    await flip(m.vss_author_member());
    await toCode();
    expect(text()).toContain(m.vss_author_member_hint());
    await press(m.vss_send());
    expect(deposit.sealReport.mock.calls[0][2].identity).toBeDefined();
  });

  it('sends what the page said once the session is gone: an anonymous report', async () => {
    session.current = { member: 'yes' };
    await toReaders();
    await flip(m.vss_author_member());
    session.current = { member: 'no' };
    await settle();
    expect(text()).toContain(m.vss_author_session_lost());
    // Back before the next step: what counts is what this screen said when it was left.
    await toCode();
    session.current = { member: 'yes' };
    await settle();
    expect(text()).toContain(m.vss_author_anonymous_hint());
    await press(m.vss_send());
    expect(signAsMember).not.toHaveBeenCalled();
    expect(deposit.sealReport.mock.calls[0][2].identity).toBeUndefined();
  });

  it('asks again when the session closed after the choice', async () => {
    session.current = { member: 'yes' };
    await toReaders();
    await flip(m.vss_author_member());
    await toCode();
    signAsMember.mockRejectedValueOnce(new VssError('no-session'));
    await press(m.vss_send());
    expect(deposit.sealReport).not.toHaveBeenCalled();
    expect(text()).toContain(m.vss_author_session_lost());
  });
});

describe('a report that may be on the server', () => {
  it('is sent again as it is, and leaving says that it may have arrived', async () => {
    deposit.fileReport.mockImplementationOnce(async (_id: string, filing: Filing) => {
      filing.inDoubt = true;
      throw new TransportFailureError('cut');
    });
    await toReaders();
    await toCode();
    expect(leaving.message()).toBe(m.vss_leave_confirm());
    await press(m.vss_send());
    expect(text()).toContain(m.vss_in_doubt());
    expect(leaving.message()).toBe(m.vss_leave_in_doubt());
    await press(m.common_retry_button());
    expect(deposit.sealReport).toHaveBeenCalledOnce();
    expect(text()).toContain(m.vss_step_filed());
  });

  it('can be changed once it is known to be nowhere', async () => {
    deposit.fileReport.mockRejectedValueOnce(new ApiRefusalError(429, 'too-many', 'refused'));
    await toReaders();
    await toCode();
    await press(m.vss_send());
    expect(text()).not.toContain(m.vss_in_doubt());
    await press(m.vss_previous());
    expect(text()).toContain(m.vss_step_readers());
  });
});

describe('a list that changes meanwhile', () => {
  it('keeps out for good somebody who left, and may come back', async () => {
    await toReaders();
    await flip('Bob');
    await toCode();
    deposit.fileReport.mockRejectedValueOnce(stale());
    served.loadScheme.mockResolvedValue(schemeOf(['dom', 'ana']));
    await press(m.vss_send());
    expect(text()).toContain(m.vss_list_changed());
    await press(m.vss_next());
    await press(m.vss_send());
    expect(deposit.sealReport.mock.calls[1][3].excluded).toEqual(['bob']);
  });

  it('says that somebody kept out now reads everything, and lets the author go on or not', async () => {
    await toReaders();
    await flip('Bob');
    await toCode();
    deposit.fileReport.mockRejectedValueOnce(stale());
    served.loadScheme.mockResolvedValue(schemeOf(['dom', 'ana', 'bob'], 'bob'));
    await press(m.vss_send());
    expect(text()).toContain(m.vss_now_root({ name: 'Bob' }));
    await press(m.vss_next());
    await press(m.vss_send());
    expect(deposit.sealReport.mock.calls[1][3].excluded).toEqual([]);
  });
});
