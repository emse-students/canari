import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE LEAVE FLUSH IS HELD BY AN iOS BACKGROUND TASK FROM BEFORE IT STARTS TO AFTER IT SETTLES
 * (2026-11-02). Order, not time: every assertion is about what was called before what.
 */
let ios = true;
vi.mock('$lib/utils/appVersion', () => ({ isIosTauriRuntime: () => ios }));
const calls: string[] = [];
let grant: number | null = 7;
const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
  calls.push(`${command}:${JSON.stringify(args)}`);
  if (command === 'begin_background_flush') return grant;
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (c: string, a: any) => invoke(c, a) }));

const { holdWhileLeaving } = await import('./backgroundFlush');

beforeEach(() => {
  ios = true;
  grant = 7;
  calls.length = 0;
  invoke.mockClear();
});

describe('holdWhileLeaving', () => {
  it('asks for the hold BEFORE the work and ends it AFTER the work settled', async () => {
    await holdWhileLeaving('read mark', async () => {
      calls.push('work');
    });
    expect(calls).toEqual([
      'begin_background_flush:{"reason":"read mark"}',
      'work',
      'end_background_flush:{"hold":7,"outcome":"done"}',
    ]);
  });

  it('ends the hold as failed when the work throws, and says so', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await holdWhileLeaving('read mark', async () => {
      throw new Error('offline');
    });
    expect(calls.at(-1)).toBe('end_background_flush:{"hold":7,"outcome":"failed"}');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('ends nothing when iOS refused the hold - the work still runs', async () => {
    grant = null;
    let ran = false;
    await holdWhileLeaving('read mark', async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(calls).toEqual(['begin_background_flush:{"reason":"read mark"}']);
  });

  it('asks nothing native off iOS', async () => {
    ios = false;
    let ran = false;
    await holdWhileLeaving('read mark', async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('holds the whole leave sequence from the screen edge, and MainChatPage delivers inside it', () => {
    const service = readFileSync('src/lib/components/layout/ChatBackgroundService.svelte', 'utf8');
    expect(service).toContain(
      "if (globalSession.isLoggedIn) void holdWhileLeaving('the leave sequence', () => leaving);"
    );
    const source = readFileSync('src/lib/components/MainChatPage.svelte', 'utf8');
    const start = source.indexOf('const offScreenChange = registerLeavingFlush(');
    expect(start).toBeGreaterThan(-1);
    const handler = source.slice(start);
    expect(handler).toContain('readMarks.flush();');
    expect(handler).toContain('flushOwedSalonMarks(reader)');
    expect(handler).toContain('getOutbox()?.flush()');
  });
});

describe('the leaving deliveries (registerLeavingFlush)', () => {
  it('runs every registered delivery and settles after all of them', async () => {
    const { registerLeavingFlush, runLeavingFlushes } = await import('./backgroundFlush');
    const ran: string[] = [];
    const offA = registerLeavingFlush('a', async () => void ran.push('a'));
    const offB = registerLeavingFlush('b', async () => {
      await Promise.resolve();
      ran.push('b');
    });
    await runLeavingFlushes();
    expect(ran.sort()).toEqual(['a', 'b']);
    offA();
    offB();
    await runLeavingFlushes();
    expect(ran).toHaveLength(2);
  });

  it('one that throws is said by name and does not stop the others', async () => {
    const { registerLeavingFlush, runLeavingFlushes } = await import('./backgroundFlush');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let other = false;
    const offA = registerLeavingFlush('broken', async () => {
      throw new Error('boom');
    });
    const offB = registerLeavingFlush('fine', async () => {
      other = true;
    });
    await runLeavingFlushes();
    expect(other).toBe(true);
    expect(error).toHaveBeenCalledWith('[LEAVE_FLUSH] broken failed: Error: boom');
    offA();
    offB();
    error.mockRestore();
  });
});
