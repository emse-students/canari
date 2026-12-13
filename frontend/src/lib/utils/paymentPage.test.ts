// @vitest-environment happy-dom
const state = vi.hoisted(() => ({ mobile: true }));
const navigateExternal = vi.fn();
const openPaymentPage = vi.fn();
const closePaymentPage = vi.fn();
const showToast = vi.fn();

vi.mock('$lib/utils/appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/appVersion')>()),
  isMobileTauriRuntime: () => state.mobile,
}));
vi.mock('$lib/utils/openExternal', () => ({
  navigateExternal: (...a: unknown[]) => navigateExternal(...a),
}));
vi.mock('$lib/services/customTabsCommands', () => ({
  openPaymentPage: (...a: unknown[]) => openPaymentPage(...a),
  closePaymentPage: (...a: unknown[]) => closePaymentPage(...a),
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import { flushMacrotask } from '../../test/flush';
import {
  closePayerPage,
  currentPayerPageEpoch,
  navigateToPayerPage,
  onPaymentPageEnded,
} from './paymentPage';
import { isLydiaPayerUrl } from './inAppBrowserAllowlist';

const URL_ = 'https://lydia-app.com/collect/payment/abc/auto';

beforeEach(() => {
  vi.clearAllMocks();
  state.mobile = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('navigateToPayerPage', () => {
  it('keeps the system browser / redirect off a phone', async () => {
    state.mobile = false;
    await navigateToPayerPage(URL_);
    expect(navigateExternal).toHaveBeenCalledWith(URL_);
    expect(openPaymentPage).not.toHaveBeenCalled();
  });

  it('opens the in-app browser on a phone and never the system browser', async () => {
    openPaymentPage.mockResolvedValue('handedOff');
    await navigateToPayerPage(URL_);
    await flushMacrotask();
    expect(openPaymentPage).toHaveBeenCalledWith(URL_);
    expect(navigateExternal).not.toHaveBeenCalled();
  });

  it('does not hold the caller until a sheet ends (iOS answers at its end)', async () => {
    openPaymentPage.mockReturnValue(new Promise(() => {}));
    await expect(navigateToPayerPage(URL_)).resolves.toBeUndefined();
  });

  it('announces the page closing in-app so a checkout reads on it', async () => {
    openPaymentPage.mockResolvedValue('dismissed');
    const ended = vi.fn();
    const off = onPaymentPageEnded(ended);
    await navigateToPayerPage(URL_);
    await flushMacrotask();
    expect(ended).toHaveBeenCalledTimes(1);
    off();
  });

  it('announces nothing for an Android hand-off: the foreground edge is its end', async () => {
    openPaymentPage.mockResolvedValue('handedOff');
    const ended = vi.fn();
    const off = onPaymentPageEnded(ended);
    await navigateToPayerPage(URL_);
    await flushMacrotask();
    expect(ended).not.toHaveBeenCalled();
    off();
  });

  it('tells the payer when the page could not open, with no silent system-browser fallback', async () => {
    openPaymentPage.mockRejectedValue(new Error('refused'));
    await navigateToPayerPage(URL_);
    await flushMacrotask();
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
    expect(navigateExternal).not.toHaveBeenCalled();
  });
});

/**
 * THE WEBVIEW IS GRANTED THE COMMAND (`customtabs:allow-open-payment-page`): a script that got into
 * it must not open an arbitrary page in a Canari-branded in-app browser. Only https on a Lydia host.
 */
describe('the payer page allowlist', () => {
  it.each([
    'https://lydia-app.com/collect/payment/abc/auto',
    'https://homologation.lydia-app.com/collect/payment/abc',
  ])('accepts %s', (url) => {
    expect(isLydiaPayerUrl(url)).toBe(true);
  });

  it.each([
    'http://lydia-app.com/collect/payment/abc',
    'https://evil.example/collect/payment/abc',
    'https://lydia-app.com.evil.example/x',
    'https://evil.example/lydia-app.com',
    'https://sub.lydia-app.com/x',
    'https://lydia-app.com@evil.example/x',
    'https://lydia-app.com:8443/x',
    'javascript:alert(1)',
    'intent://lydia-app.com/#Intent;end',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(isLydiaPayerUrl(url)).toBe(false);
  });

  it('refuses a non-Lydia page on a phone: the plugin is never asked, the payer is told, loudly', async () => {
    await navigateToPayerPage('https://evil.example/phish');
    expect(openPaymentPage).not.toHaveBeenCalled();
    expect(navigateExternal).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
  });

  it('refuses an http Lydia page on a phone', async () => {
    await navigateToPayerPage('http://lydia-app.com/collect/payment/abc');
    expect(openPaymentPage).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});

/** A return is told from the next by a FACT: a payer page was opened. No shared flag. */
describe('the payer page epoch', () => {
  it('counts the pages opened, and a refused page is not one', async () => {
    openPaymentPage.mockResolvedValue('handedOff');
    const before = currentPayerPageEpoch();
    await navigateToPayerPage('https://evil.example/phish');
    expect(currentPayerPageEpoch()).toBe(before);
    await navigateToPayerPage(URL_);
    expect(currentPayerPageEpoch()).toBe(before + 1);
  });

  it('a deep link with no watcher leaves nothing claimed: closing the page moves no epoch', async () => {
    closePaymentPage.mockResolvedValue('dismissed');
    const before = currentPayerPageEpoch();
    await closePayerPage();
    expect(currentPayerPageEpoch()).toBe(before);
  });
});

describe('the end of a page is announced only when the payer closed it', () => {
  it.each([
    ['dismissed', 1],
    ['completed', 0],
    ['cancelled', 0],
    ['handedOff', 0],
  ])('%s announces the end %i time(s)', async (outcome, times) => {
    const onEnded = vi.fn();
    const off = onPaymentPageEnded(onEnded);
    openPaymentPage.mockResolvedValue(outcome);
    await navigateToPayerPage(URL_);
    await flushMacrotask();
    expect(onEnded).toHaveBeenCalledTimes(times);
    off();
  });
});

describe('closePayerPage', () => {
  it('closes the payer page on a phone', async () => {
    closePaymentPage.mockResolvedValue('dismissed');
    await closePayerPage();
    expect(closePaymentPage).toHaveBeenCalledTimes(1);
  });

  it('does nothing off a phone', async () => {
    state.mobile = false;
    await closePayerPage();
    expect(closePaymentPage).not.toHaveBeenCalled();
  });

  it('swallows a failed close, loudly', async () => {
    closePaymentPage.mockRejectedValue(new Error('x'));
    await expect(closePayerPage()).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });
});
