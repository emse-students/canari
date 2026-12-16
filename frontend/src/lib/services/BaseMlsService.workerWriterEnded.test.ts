// @vitest-environment happy-dom
/**
 * WHAT A REFUSED STATE WRITE DOES IN THE BROWSER-WIDE WORKER (review of #4937, gate 1 follow-up).
 *
 * In a page the refusal reloads the document. A worker has no document and no reload, so the
 * handler used to return silently: the worker stayed `owner`, latched, and every ratchet advance of
 * every tab was lost with nothing logged. Now it says so at `error` and tells its host, which gives
 * ownership up (`MlsHostCore.abandonOwnership`).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseMlsService } from '$lib/services/BaseMlsService';

abstract class Harness extends BaseMlsService {
  protected override pausePlatformSocket(): void {}
}

const makeService = (): BaseMlsService =>
  new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');

const seams = (svc: BaseMlsService) =>
  svc as unknown as {
    endDocumentAfterRefusedRotation: () => void;
    reloadDocument: () => void;
  };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a refused state write with no document to reload', () => {
  it('logs at error, tells the host once and never reloads', () => {
    vi.stubGlobal('document', undefined);
    const svc = makeService();
    const reload = vi.spyOn(seams(svc), 'reloadDocument').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const heard: string[] = [];
    svc.onWriterEnded((reason) => heard.push(reason));

    seams(svc).endDocumentAfterRefusedRotation();

    expect(heard).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
    expect(error.mock.calls.some((c) => String(c[0]).includes('browser-wide worker'))).toBe(true);
  });

  it('says so at error when no host listens, and does not throw', () => {
    vi.stubGlobal('document', undefined);
    const svc = makeService();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => seams(svc).endDocumentAfterRefusedRotation()).not.toThrow();
    expect(error.mock.calls.some((c) => String(c[0]).includes('no host listens'))).toBe(true);
  });

  it('a throwing host listener is logged, not propagated', () => {
    vi.stubGlobal('document', undefined);
    const svc = makeService();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    svc.onWriterEnded(() => {
      throw new Error('boom');
    });
    expect(() => seams(svc).endDocumentAfterRefusedRotation()).not.toThrow();
    expect(error.mock.calls.some((c) => String(c[0]).includes('failed to give ownership up'))).toBe(
      true
    );
  });
});
