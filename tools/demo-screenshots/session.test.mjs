import { expect, test } from 'bun:test';
import { captureScreenshot, emulateFocusedWindow } from './session.mjs';

test('the shooter forces the page to answer as a focused window', async () => {
  const sent = [];
  await emulateFocusedWindow({ send: async (method, params) => void sent.push([method, params]) });
  expect(sent).toEqual([['Emulation.setFocusEmulationEnabled', { enabled: true }]]);
});

const FAST = { frameMs: 50, shotMs: 50, vitalsMs: 50 };

/** A fake page session: `answers` maps a method (or a Runtime.evaluate expression fragment) to its reply; `hang` never answers. */
function fakeCdp({ hang = [], frames = true } = {}) {
  const sent = [];
  return {
    sent,
    send: (method, params = {}) => {
      sent.push(method);
      if (hang.includes(method)) return new Promise(() => {});
      if (method === 'Page.captureScreenshot') return Promise.resolve({ data: 'PNG' });
      if (method === 'Target.getTargets') return Promise.resolve({ targetInfos: [{ type: 'page' }, { type: 'shared_worker' }] });
      const expr = params.expression ?? '';
      if (expr.includes('requestAnimationFrame') && !frames) return new Promise(() => {});
      const value = expr.includes('visibilityState') ? 'hidden' : expr.includes('hasFocus') ? false : expr.includes('readyState') ? 'complete' : 7;
      return Promise.resolve({ result: { value } });
    },
  };
}

test('a screenshot is asked for only after the page proved it draws frames', async () => {
  const cdp = fakeCdp();
  expect(await captureScreenshot(cdp, () => {})).toBe('PNG');
  expect(cdp.sent).toEqual(['Runtime.evaluate', 'Page.captureScreenshot']);
});

test('a screenshot that never answers fails carrying the page vitals', async () => {
  const cdp = fakeCdp({ hang: ['Page.captureScreenshot'] });
  const lines = [];
  const err = await captureScreenshot(cdp, (l) => lines.push(l), FAST).catch((e) => e);
  expect(err.message).toContain('Page.captureScreenshot did not answer in 0.05 s');
  expect(err.message).toContain('"visibility":"hidden"');
  expect(err.message).toContain('"targets":"page,shared_worker"');
  expect(lines.some((l) => l.includes('page vitals'))).toBe(true);
});

test('a page that draws no frame is named as that, not as a screenshot stall', async () => {
  const cdp = fakeCdp({ frames: false });
  const err = await captureScreenshot(cdp, () => {}, FAST).catch((e) => e);
  expect(err.message).toContain('Runtime.evaluate did not answer in 0.05 s');
  expect(cdp.sent).not.toContain('Page.captureScreenshot');
  expect(err.message).toContain('"frames":"no answer');
});
