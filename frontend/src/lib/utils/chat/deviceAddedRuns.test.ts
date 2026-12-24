import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '$lib/types';
import type { MessageGroup } from '$lib/utils/messageGrouping';
import { deviceAddedLineId } from './listPreview';
import { collapseDeviceAddedRuns } from './deviceAddedRuns';

const row = (id: string, content: string): MessageGroup => ({
  type: 'message',
  message: { id, content, isSystem: true } as ChatMessage,
});
const device = (key: string, content = 'A a ajouté un appareil') =>
  row(deviceAddedLineId('g1', key), content);
const ids = (groups: MessageGroup[]) =>
  groups.map((g) => (g.type === 'message' ? g.message.id : g.type));

describe('collapseDeviceAddedRuns', () => {
  it('draws a burst of identical device lines once, keeping the last', () => {
    const out = collapseDeviceAddedRuns([device('k1'), device('k2'), device('k3')]);
    expect(ids(out)).toEqual([deviceAddedLineId('g1', 'k3')]);
  });

  it('folds across time separators and drops the ones that preceded a hidden line', () => {
    const sep: MessageGroup = { type: 'time_separator', time: '10:00' };
    const out = collapseDeviceAddedRuns([device('k1'), sep, device('k2')]);
    expect(ids(out)).toEqual([deviceAddedLineId('g1', 'k2')]);
  });

  it('keeps a real message between two device lines, and a different contact apart', () => {
    const talk = row('m1', 'salut');
    const out = collapseDeviceAddedRuns([
      device('k1'),
      talk,
      device('k2'),
      device('k3', 'B a ajouté un appareil'),
    ]);
    expect(ids(out)).toEqual([
      deviceAddedLineId('g1', 'k1'),
      'm1',
      deviceAddedLineId('g1', 'k2'),
      deviceAddedLineId('g1', 'k3'),
    ]);
  });

  it('leaves a lone device line and an empty thread alone', () => {
    expect(collapseDeviceAddedRuns([])).toEqual([]);
    expect(ids(collapseDeviceAddedRuns([device('k1')]))).toEqual([deviceAddedLineId('g1', 'k1')]);
  });
});
