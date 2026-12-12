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
import { closePayerPage, navigateToPayerPage, onPaymentPageEnded } from './paymentPage';

const URL_ = 'https://pay.example.invalid/checkout';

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
