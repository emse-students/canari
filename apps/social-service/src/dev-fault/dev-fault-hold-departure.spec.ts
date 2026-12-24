/// <reference types="jest" />

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertDevFaultConfigured,
  devFaultEnabled,
  devFaultMiddleware,
  holdDepartureIfArmed,
  parseHoldMs,
  MAX_HOLD_MS,
} from './dev-fault-hold-departure';

const DEV = 'https://dev.canari-emse.fr';

describe('the dev-only hold-departure seam', () => {
  it.each([
    ['https://canari-emse.fr'],
    ['https://canari-emse.fr,https://dev.canari-emse.fr'],
    ['https://dev.canari-emse.fr,https://canari-emse.fr'],
    ['https://dev.canari-emse.fr.evil.example'],
    [''],
    [undefined],
  ])('is not enabled, and REFUSES TO BOOT when asked, outside dev (FRONTEND_URL=%s)', (url) => {
    const env = { DEV_FAULT_HOLD_DEPARTURE: 'true', FRONTEND_URL: url } as NodeJS.ProcessEnv;
    expect(devFaultEnabled(env)).toBe(false);
    expect(() => assertDevFaultConfigured(env)).toThrow(/refusing to boot/);
  });

  it('is off, and boots, when the switch is absent, empty or false on any estate', () => {
    for (const v of [undefined, '', 'false']) {
      const env = { DEV_FAULT_HOLD_DEPARTURE: v, FRONTEND_URL: 'https://canari-emse.fr' };
      expect(assertDevFaultConfigured(env as NodeJS.ProcessEnv)).toBe(false);
      expect(devFaultEnabled(env as NodeJS.ProcessEnv)).toBe(false);
    }
  });

  it('is on only for exactly "true" on dev', () => {
    const on = { DEV_FAULT_HOLD_DEPARTURE: 'true', FRONTEND_URL: DEV } as NodeJS.ProcessEnv;
    expect(assertDevFaultConfigured(on)).toBe(true);
    expect(devFaultEnabled(on)).toBe(true);
    expect(() =>
      assertDevFaultConfigured({ DEV_FAULT_HOLD_DEPARTURE: '1', FRONTEND_URL: DEV })
    ).toThrow(/exactly/);
  });

  it('parses a bounded positive hold and ignores anything else', () => {
    expect(parseHoldMs('2500')).toBe(2500);
    expect(parseHoldMs('999999')).toBe(MAX_HOLD_MS);
    for (const bad of [undefined, '', '0', '-5', '1e3', 'abc', ['5'], '1234567']) {
      expect(parseHoldMs(bad)).toBeNull();
    }
  });

  it('holds only inside a request the middleware armed, and never otherwise', async () => {
    jest.useFakeTimers();
    try {
      // Not armed: resolves with no timer pending.
      await holdDepartureIfArmed('unarmed');
      expect(jest.getTimerCount()).toBe(0);

      let done = false;
      devFaultMiddleware(
        { query: { devHoldDepartureMs: '500' }, method: 'DELETE', path: '/x' } as never,
        {} as never,
        () => {
          void holdDepartureIfArmed('armed').then(() => {
            done = true;
          });
        }
      );
      await Promise.resolve();
      expect(jest.getTimerCount()).toBe(1);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(500);
      expect(done).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('works through a real Express chain: armed by the parameter, held, then answered; unarmed otherwise', async () => {
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use(devFaultMiddleware);
    app.delete('/kick', async (_req, res) => {
      const t0 = Date.now();
      await holdDepartureIfArmed('chain');
      res.json({ heldMs: Date.now() - t0 });
    });
    const server = app.listen(0);
    try {
      const { port } = server.address() as { port: number };
      const plain = (await (
        await fetch(`http://127.0.0.1:${port}/kick`, { method: 'DELETE' })
      ).json()) as { heldMs: number };
      const armedRes = (await (
        await fetch(`http://127.0.0.1:${port}/kick?devHoldDepartureMs=300`, { method: 'DELETE' })
      ).json()) as { heldMs: number };
      expect(plain.heldMs).toBeLessThan(150);
      expect(armedRes.heldMs).toBeGreaterThanOrEqual(250);
    } finally {
      server.close();
    }
  });

  it('a request without the parameter passes straight through unarmed', async () => {
    const next = jest.fn();
    devFaultMiddleware({ query: {}, method: 'DELETE', path: '/x' } as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('is wired in main.ts behind the guard, and production compose never names the switch', () => {
    const main = readFileSync(join(__dirname, '..', 'main.ts'), 'utf8');
    expect(main.indexOf('bodyParser.urlencoded')).toBeLessThan(
      main.indexOf('app.use(devFaultMiddleware)')
    );
    expect(main).toMatch(
      /if \(devFaultEnabled\(process\.env\)\)\s*{\s*app\.use\(devFaultMiddleware\)/
    );
    const prod = readFileSync(
      join(__dirname, '..', '..', '..', '..', 'infrastructure', 'docker-compose.prod.yml'),
      'utf8'
    );
    expect(prod).not.toContain('DEV_FAULT_HOLD_DEPARTURE');
    const dev = readFileSync(
      join(__dirname, '..', '..', '..', '..', 'infrastructure', 'docker-compose.dev.yml'),
      'utf8'
    );
    expect(dev).toContain('DEV_FAULT_HOLD_DEPARTURE: "true"');
  });
});
