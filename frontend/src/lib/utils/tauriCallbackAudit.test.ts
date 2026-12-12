// @vitest-environment happy-dom
import { Log } from './Log';
import { forgetTauriCallbackAuditForTest, installTauriCallbackAudit } from './tauriCallbackAudit';

const WARNING = (id: number) =>
  `[TAURI] Couldn't find callback id ${id}. This might happen when the app is reloaded while Rust is running an asynchronous operation.`;

describe('installTauriCallbackAudit', () => {
  const originalWarn = console.warn;
  let clock = 1000;
  let logged: string[];

  beforeEach(() => {
    forgetTauriCallbackAuditForTest();
    clock = 1000;
    logged = [];
    vi.spyOn(Log, 'i').mockImplementation((_tag: string, message?: unknown) => {
      logged.push(String(message));
    });
    console.warn = vi.fn();
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      callbacks: new Map<number, unknown>(),
    };
  });

  afterEach(() => {
    console.warn = originalWarn;
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('names the age of the id the runtime could not find', () => {
    installTauriCallbackAudit(() => clock);
    const registry = (
      window as unknown as { __TAURI_INTERNALS__: { callbacks: Map<number, unknown> } }
    ).__TAURI_INTERNALS__.callbacks;
    registry.set(42, () => {});
    clock = 13_500;
    registry.delete(42);
    console.warn(WARNING(42));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('callback 42 was registered 12500 ms ago');
  });

  it('says so when the id was never registered here, and ignores every other warning', () => {
    installTauriCallbackAudit(() => clock);
    console.warn(WARNING(7));
    console.warn('something else');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('callback 7 was registered before');
  });

  it('does not read a stack at registration, only when the runtime warns, and adds no second warning', () => {
    const warnLog = vi.spyOn(Log, 'w');
    installTauriCallbackAudit(() => clock);
    const registry = (
      window as unknown as { __TAURI_INTERNALS__: { callbacks: Map<number, unknown> } }
    ).__TAURI_INTERNALS__.callbacks;
    // The real shape of a V8 stack for an Error made inside the registry.set wrapper.
    const read = vi.fn(() =>
      [
        'Error',
        '    at Map.registry.set (https://localhost/app.js:1:1)',
        '    at register (https://localhost/app.js:2:2)',
        '    at invoke (https://localhost/app.js:3:3)',
      ].join('\n')
    );
    class Traced extends Error {
      constructor() {
        super();
        // The engine defines `stack` on the instance itself, so the counting getter goes there.
        Object.defineProperty(this, 'stack', { get: read });
      }
    }
    vi.stubGlobal('Error', Traced);
    registry.set(1, () => {});
    expect(read).not.toHaveBeenCalled();
    console.warn(WARNING(1));
    expect(read).toHaveBeenCalled();
    // The first frame is the wrapper itself; the evidence starts at the code that registered.
    expect(logged[0]).toContain('at register (/app.js < at invoke (/app.js');
    expect(logged[0]).not.toContain('registry.set');
    expect(warnLog).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('is a no-op without the runtime registry', () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    const before = console.warn;
    installTauriCallbackAudit(() => clock);
    expect(console.warn).toBe(before);
  });
});
