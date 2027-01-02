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

  it('folds across time separators and keeps the last one before the kept line', () => {
    const s1: MessageGroup = { type: 'time_separator', time: '10:00' };
    const s2: MessageGroup = { type: 'time_separator', time: '11:00' };
    const out = collapseDeviceAddedRuns([device('k1'), s1, s2, device('k2')]);
    expect(out).toEqual([s2, device('k2')]);
  });

  it('a date separator breaks a run: one line per day', () => {
    const day: MessageGroup = { type: 'date_separator', date: 'Hier' };
    const out = collapseDeviceAddedRuns([device('k1'), device('k2'), day, device('k3')]);
    expect(ids(out)).toEqual([
      deviceAddedLineId('g1', 'k2'),
      'date_separator',
      deviceAddedLineId('g1', 'k3'),
    ]);
  });

  it('folds the lines of one user whatever language each was stored in, and keeps users apart', () => {
    const out = collapseDeviceAddedRuns([
      device('u-a:web-u-a-1-aaaa|01', 'A a ajouté un appareil'),
      device('u-a:ios-u-a-2-bbbb|02', 'A added a device'),
      device('u-b:web-u-b-3-cccc|03', 'A added a device'),
    ]);
    expect(ids(out)).toEqual([
      deviceAddedLineId('g1', 'u-a:ios-u-a-2-bbbb|02'),
      deviceAddedLineId('g1', 'u-b:web-u-b-3-cccc|03'),
    ]);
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
