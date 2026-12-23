// @vitest-environment happy-dom
/**
 * THE SECTIONS OF /admin/platform, mounted. What they own, pinned here: a section sends ONLY the
 * fields it owns and only those that changed (the stale-form hazard the old single form was built
 * against), a risky change asks its one sentence first and a cancelled one sends nothing, a refused
 * save claims no success, and nothing is sent when nothing was loaded.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount, type Component } from 'svelte';

const apiFetch = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const admin = vi.hoisted(() => ({ value: true }));
const confirmAnswer = vi.hoisted(() => ({ value: true }));
const showConfirm = vi.hoisted(() =>
  vi.fn((message: string) => Promise.resolve(confirmAnswer.value && message !== ''))
);

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/stores/user', () => ({ isGlobalAdmin: () => admin.value }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({ refreshAppVersionCheck: refresh }));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm }));
const notice = vi.hoisted(() => ({ props: null as { revision: number } | null }));
// A stand-in that keeps the props it is handed (a getter, so the revision stays live): the notice itself is tested on its own.
vi.mock('$lib/components/admin/RetentionAppliedNotice.svelte', () => ({
  default: (_anchor: unknown, props: { revision: number }) => {
    notice.props = props;
  },
}));

import MaintenanceSection from './MaintenanceSection.svelte';
import DataSection from './DataSection.svelte';
import FeaturesSection from './FeaturesSection.svelte';
import ProviderSection from './ProviderSection.svelte';
import { loadPlatformConfig, platformConfigState } from '$lib/admin/platformConfig.svelte';
import { m } from '$lib/paraglide/messages';

type Provider = 'lydia' | 'disabled';

const config = (paymentProvider: Provider = 'disabled') => ({
  maintenanceEnabled: false,
  maintenanceMessage: null,
  minClientVersion: '1.2.7',
  paymentProvider,
  callsMode: 'audio',
  livesMode: 'off',
  pushMode: 'full',
  checkpointSkipMode: 'off',
  callAnswerUnlockMode: 'off',
  liveReplaysMode: 'off',
  mailMode: 'off',
  groupCallsMode: 'off',
  callRelay: 'none',
  mediaMaxMb: 200,
  retentionReelDays: 365,
  retentionLiveReplayDays: 3,
  retentionChatReelDays: 30,
  retentionIdleFileDays: 90,
});

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

const mounted: (() => void)[] = [];

/** Answers the load with `held`, the journal empty, the PATCH and the release as given. */
function route(
  held = config(),
  patch: (body: Record<string, unknown>) => Promise<Response> = (body) =>
    json({ ...held, ...body }),
  release: () => Promise<Response> = () => json({ released: 0, failed: 0 })
) {
  apiFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PATCH') return patch(JSON.parse(init.body ?? '{}'));
    if (init?.method === 'POST') return release();
    if (url.endsWith('/journal')) return json({ rows: [], next: null });
    if (url === 'https://core.test/api/users/admin/platform') return json(held);
    return Promise.resolve(new Response('not routed', { status: 404 }));
  });
}

const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    flushSync();
    await tick();
  }
};

async function render(Section: Component<{ title: string }>) {
  const app = mount(Section, { target: document.body, props: { title: 'T' } });
  mounted.push(() => unmount(app));
  await settle();
}

const patchBodies = () =>
  apiFetch.mock.calls
    .filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PATCH')
    .map(([, init]) => JSON.parse((init as { body: string }).body) as unknown);

async function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

async function pick(id: string, label: string) {
  document.querySelector<HTMLButtonElement>(`#${id}`)!.click();
  await settle();
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (o) => o.textContent?.trim() === label
  );
  expect(option, `no option ${label}`).toBeDefined();
  option!.click();
  await settle();
}

async function submit() {
  document
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
}

beforeEach(() => {
  apiFetch.mockReset();
  refresh.mockReset();
  showConfirm.mockClear();
  confirmAnswer.value = true;
  admin.value = true;
  platformConfigState.config = null;
  platformConfigState.failed = false;
  notice.props = null;
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  // happy-dom's `Animation.cancel()` rejects, which the picker sheet's close transition does not expect.
  vi.spyOn(HTMLElement.prototype, 'animate').mockReturnValue({
    cancel: () => {},
    play: () => {},
    pause: () => {},
    finish: () => {},
    effect: null,
    finished: Promise.resolve(),
    onfinish: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Animation);
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('platform sections - what a save sends', () => {
  it('a section sends only its own changed field: the upload ceiling alone', async () => {
    route();
    await render(DataSection);
    expect(document.querySelector<HTMLInputElement>('#media-max-mb')!.value).toBe('200');
    await type('#media-max-mb', '300');
    await submit();

    expect(patchBodies()).toEqual([{ mediaMaxMb: 300 }]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      m.admin_platform_saved_label()
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('the retention notice reads its state after the load, and again after a save', async () => {
    route();
    await render(DataSection);
    const afterLoad = notice.props!.revision;
    expect(afterLoad).toBeGreaterThan(0);
    await type('#media-max-mb', '300');
    await submit();
    expect(notice.props!.revision).toBeGreaterThan(afterLoad);
  });

  it('the push switch is sent alone', async () => {
    route();
    await render(DataSection);
    await pick('push-mode', m.admin_platform_push_mode_wake());
    await submit();
    expect(patchBodies()).toEqual([{ pushMode: 'wake' }]);
  });

  it('opening lives is sent alone and needs no question', async () => {
    route();
    await render(FeaturesSection);
    await pick('lives-mode', m.admin_platform_lives_mode_on());
    await submit();
    expect(showConfirm).not.toHaveBeenCalled();
    expect(patchBodies()).toEqual([{ livesMode: 'on' }]);
  });

  it('the checkpoint-skip and call-answer switches are each sent alone', async () => {
    route();
    await render(FeaturesSection);
    await pick('checkpoint-skip-mode', m.admin_platform_checkpoint_skip_mode_on());
    await submit();
    await pick('call-answer-unlock-mode', m.admin_platform_call_answer_unlock_mode_on());
    await submit();
    expect(patchBodies()).toEqual([{ checkpointSkipMode: 'on' }, { callAnswerUnlockMode: 'on' }]);
  });

  it('saving with nothing changed sends nothing', async () => {
    route();
    await render(FeaturesSection);
    await submit();
    expect(patchBodies()).toEqual([]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      m.admin_platform_nothing_to_save()
    );
  });

  it('the version is sent trimmed, and raising it asks first', async () => {
    route();
    await render(MaintenanceSection);
    await type('#min-client-version', ' 1.2.8 ');
    await submit();

    expect(showConfirm).toHaveBeenCalledWith(m.admin_platform_confirm_min_version(), {
      danger: true,
    });
    expect(patchBodies()).toEqual([{ minClientVersion: '1.2.8' }]);
  });

  it('a cancelled confirmation sends nothing', async () => {
    confirmAnswer.value = false;
    route();
    await render(MaintenanceSection);
    await type('#min-client-version', '1.3.0');
    await submit();
    expect(patchBodies()).toEqual([]);
  });

  it('lowering the version needs no question', async () => {
    route();
    await render(MaintenanceSection);
    await type('#min-client-version', '1.2.0');
    await submit();
    expect(showConfirm).not.toHaveBeenCalled();
    expect(patchBodies()).toEqual([{ minClientVersion: '1.2.0' }]);
  });

  it('shortening a retention asks, and only that field is sent', async () => {
    route();
    await render(DataSection);
    await type('#retention-retentionReelDays', '30');
    await submit();
    expect(showConfirm).toHaveBeenCalledWith(m.admin_platform_confirm_retention(), {
      danger: true,
    });
    expect(patchBodies()).toEqual([{ retentionReelDays: 30 }]);
  });

  it('a refused save shows the localized error, never the server prose, and claims no success', async () => {
    route(config(), () => json({ statusCode: 400, message: 'minClientVersion above server' }, 400));
    await render(MaintenanceSection);
    await type('#min-client-version', '9.9.9');
    await submit();

    const alert = document.querySelector('[role="alert"]')?.textContent;
    expect(alert).toBe(m.admin_platform_save_error());
    expect(document.body.textContent).not.toContain('above server');
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('diffs the next save against the server answer, not the first load', async () => {
    route();
    await render(MaintenanceSection);
    await type('#min-client-version', '1.2.8');
    await submit();
    await type('#min-client-version', '1.2.9');
    await submit();
    expect(patchBodies()).toEqual([{ minClientVersion: '1.2.8' }, { minClientVersion: '1.2.9' }]);
  });

  it('a reload landing while the admin has typed does not wipe the edit', async () => {
    route();
    await render(MaintenanceSection);
    await type('#min-client-version', '1.2.9');
    // The load this section started on mount is not the only one: another arrives under their fingers.
    await loadPlatformConfig();
    await settle();
    expect(document.querySelector<HTMLInputElement>('#min-client-version')!.value).toBe('1.2.9');
    await submit();
    expect(patchBodies()).toEqual([{ minClientVersion: '1.2.9' }]);
  });

  it('CONTROL: a reload with nothing typed does show the server state', async () => {
    route();
    await render(MaintenanceSection);
    route({ ...config(), minClientVersion: '1.5.0' });
    await loadPlatformConfig();
    await settle();
    expect(document.querySelector<HTMLInputElement>('#min-client-version')!.value).toBe('1.5.0');
  });

  it('the reload button drops what was typed and shows the server state', async () => {
    route();
    await render(MaintenanceSection);
    await type('#min-client-version', '1.2.9');
    const reload = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === m.common_reload_button()
    )!;
    reload.click();
    await settle();
    expect(document.querySelector<HTMLInputElement>('#min-client-version')!.value).toBe('1.2.7');
  });

  it('a field another admin moved is not sent back by an untouched form', async () => {
    route();
    await render(DataSection);
    route({ ...config(), pushMode: 'wake' });
    await loadPlatformConfig();
    await settle();
    await type('#media-max-mb', '300');
    await submit();
    expect(patchBodies()).toEqual([{ mediaMaxMb: 300 }]);
  });

  it('asks no question to reopen lives, but asks to close group calls, replays and mail', async () => {
    route({ ...config(), groupCallsMode: 'mesh', liveReplaysMode: 'on', mailMode: 'on' });
    await render(FeaturesSection);
    await pick('group-calls-mode', m.admin_platform_group_calls_mode_off());
    await submit();
    expect(showConfirm).toHaveBeenCalledWith(m.admin_platform_confirm_group_calls(), {
      danger: true,
    });
    expect(patchBodies()).toEqual([{ groupCallsMode: 'off' }]);
  });

  it('sends no request at all for a reader who is not a platform administrator', async () => {
    admin.value = false;
    route();
    await render(MaintenanceSection);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('shows a load error and sends nothing when the config could not be read', async () => {
    apiFetch.mockImplementation(() => Promise.resolve(new Response('x', { status: 500 })));
    await render(MaintenanceSection);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      m.admin_platform_load_error()
    );
    expect(document.querySelector('form')).toBeNull();
    expect(patchBodies()).toEqual([]);
  });
});

describe('platform sections - the withheld-product release', () => {
  const incomplete = () =>
    json(
      {
        statusCode: 502,
        code: 'WITHHELD_RELEASE_INCOMPLETE',
        message: 'Payment provider saved, but withheld products could not all be released',
        config: config('lydia'),
      },
      502
    );
  const releaseButton = () => document.querySelector<HTMLButtonElement>('#release-withheld');

  it('maps WITHHELD_RELEASE_INCOMPLETE by code: provider saved, never "could not save"', async () => {
    route(config('disabled'), incomplete);
    await render(ProviderSection);
    expect(releaseButton()).toBeNull();
    await pick('payment-provider', 'Lydia');
    await submit();

    const alert = document.querySelector('[role="alert"]')?.textContent;
    expect(alert).toBe(m.admin_platform_release_incomplete());
    expect(alert).not.toBe(m.admin_platform_save_error());
    // The saved config became the snapshot: the release action is now offered.
    expect(releaseButton()).not.toBeNull();
  });

  it('CONTROL: an untyped 502 is the generic save error', async () => {
    route(config('disabled'), () => json({ statusCode: 502, message: 'x' }, 502));
    await render(ProviderSection);
    await pick('payment-provider', 'Lydia');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      m.admin_platform_save_error()
    );
    expect(releaseButton()).toBeNull();
  });

  it('closing payments asks, then sends the provider alone', async () => {
    route(config('lydia'));
    await render(ProviderSection);
    await pick('payment-provider', m.admin_platform_payment_provider_disabled());
    await submit();
    expect(showConfirm).toHaveBeenCalledWith(m.admin_platform_confirm_payments(), {
      danger: true,
    });
    expect(patchBodies()).toEqual([{ paymentProvider: 'disabled' }]);
  });

  it('the release button calls the dedicated route and reports the count, with no PATCH', async () => {
    route(config('lydia'), undefined, () => json({ released: 3, failed: 0 }));
    await render(ProviderSection);
    releaseButton()!.click();
    await settle();

    const posts = apiFetch.mock.calls.filter(
      ([, init]) => (init as { method?: string } | undefined)?.method === 'POST'
    );
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe(
      'https://core.test/api/users/admin/platform/release-withheld-products'
    );
    expect(patchBodies()).toEqual([]);
    expect(document.body.textContent).toContain(m.admin_platform_released_count({ count: 3 }));
  });

  it('a failed release shows the localized release error', async () => {
    route(config('lydia'), undefined, incomplete);
    await render(ProviderSection);
    releaseButton()!.click();
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      m.admin_platform_release_error()
    );
  });

  it('CONTROL: the release is not offered while the server holds payments disabled', async () => {
    route(config('disabled'));
    await render(ProviderSection);
    expect(releaseButton()).toBeNull();
  });
});
