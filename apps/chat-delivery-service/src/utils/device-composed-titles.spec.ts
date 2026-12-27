import {
  COMPOSED_TITLES_VERSION,
  composesTitlesOnDevice,
  contentFreePush,
  parseComposedTitlesVersion,
} from './device-composed-titles';

describe('parseComposedTitlesVersion', () => {
  it.each([
    [1, 1],
    [0, 0],
    [undefined, 0],
    [null, 0],
    ['1', 0],
    [-1, 0],
    [1.5, 0],
    [99999, 0],
  ])('%p reads %p (anything unreadable states nothing)', (raw, want) => {
    expect(parseComposedTitlesVersion(raw)).toBe(want);
  });
});

describe('composesTitlesOnDevice', () => {
  it('is true only for a stated capability at or above the version', () => {
    expect(composesTitlesOnDevice(COMPOSED_TITLES_VERSION)).toBe(true);
    expect(composesTitlesOnDevice(0)).toBe(false);
    expect(composesTitlesOnDevice(null)).toBe(false);
    expect(composesTitlesOnDevice(undefined)).toBe(false);
  });
});

describe('contentFreePush', () => {
  it('drops both names, keeps the channel id, and does not touch its input', () => {
    const data = { type: 'channel', channelId: 'c1', channelName: 'g', workspaceName: 'W' };
    const out = contentFreePush('W - #g', data);
    expect(out.title).toBe('Canari');
    expect(out.data).toEqual({ type: 'channel', channelId: 'c1' });
    expect(data.workspaceName).toBe('W');
  });
});
