// @vitest-environment happy-dom
import { Log } from './Log';
import { forgetConsoleWrapperForTest, installConsoleIdTruncation } from './logTruncate';
import { forgetSvelteWarningAuditForTest, installSvelteWarningAudit } from './svelteWarningAudit';
import { readerFrames } from './stackFrames';

describe('installSvelteWarningAudit', () => {
  const originalWarn = console.warn;
  let logged: string[];
  let native: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    forgetSvelteWarningAuditForTest();
    forgetConsoleWrapperForTest();
    logged = [];
    vi.spyOn(Log, 'i').mockImplementation((_tag: string, message?: unknown) => {
      logged.push(String(message));
    });
    native = vi.fn();
    console.warn = native as unknown as typeof console.warn;
    // The audit reads the warning on the console wrapper the app installs, so the tests use that one.
    installConsoleIdTruncation();
  });

  afterEach(() => {
    console.warn = originalWarn;
    vi.restoreAllMocks();
  });

  it('adds one info line for a derived_inert warning, in its production and dev forms', () => {
    installSvelteWarningAudit();
    console.warn('https://svelte.dev/e/derived_inert');
    console.warn('%c[svelte] derived_inert\n%cReading a derived', 'bold', 'normal');
    expect(logged).toHaveLength(2);
    expect(logged[0]).toContain('derived_inert read by');
  });

  it('passes the warning through and ignores every other one', () => {
    installSvelteWarningAudit();
    console.warn('something else');
    expect(native).toHaveBeenCalledWith(expect.any(String), 'something else');
    expect(logged).toHaveLength(0);
  });

  it('is installed once', () => {
    installSvelteWarningAudit();
    installSvelteWarningAudit();
    console.warn('https://svelte.dev/e/derived_inert');
    expect(logged).toHaveLength(1);
  });

  it('keeps the reader frames and drops the host', () => {
    const stack = [
      'Error',
      '    at wrapper (https://h.example/src/lib/utils/svelteWarningAudit.ts:1:1)',
      '    at reader (https://h.example/chunks/Chat.js:10:5)',
      '    at caller (https://h.example/chunks/Chat.js:20:7)',
    ].join('\n');
    const frames = readerFrames(stack, ['svelteWarningAudit']);
    expect(frames).toBe('at reader (/chunks/Chat.js:10:5) < at caller (/chunks/Chat.js:20:7)');
    expect(frames).not.toContain('h.example');
  });
});
