import { expect, test } from 'bun:test';
import { emulateFocusedWindow } from './session.mjs';

test('the shooter forces the page to answer as a focused window', async () => {
  const sent = [];
  await emulateFocusedWindow({ send: async (method, params) => void sent.push([method, params]) });
  expect(sent).toEqual([['Emulation.setFocusEmulationEnabled', { enabled: true }]]);
});
