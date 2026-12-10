// @vitest-environment happy-dom
import { Log } from './Log';
import {
  forgetSvelteWarningAuditForTest,
  installSvelteWarningAudit,
  readerFrames,
} from './svelteWarningAudit';

describe('installSvelteWarningAudit', () => {
  const originalWarn = console.warn;
  let logged: string[];

  beforeEach(() => {
    forgetSvelteWarningAuditForTest();
    logged = [];
    vi.spyOn(Log, 'i').mockImplementation((_tag: string, message?: unknown) => {
      logged.push(String(message));
    });
    console.warn = vi.fn();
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
    const inner = console.warn as ReturnType<typeof vi.fn>;
    installSvelteWarningAudit();
    console.warn('something else');
    expect(inner).toHaveBeenCalledWith('something else');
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
      '    at a (https://h.example/x.js:1:1)',
      '    at b (https://h.example/x.js:2:2)',
      '    at reader (https://h.example/chunks/Chat.js:10:5)',
      '    at caller (https://h.example/chunks/Chat.js:20:7)',
    ].join('\n');
    const frames = readerFrames(stack);
    expect(frames).toBe('at reader (/chunks/Chat.js:10:5) < at caller (/chunks/Chat.js:20:7)');
    expect(frames).not.toContain('h.example');
  });
});
