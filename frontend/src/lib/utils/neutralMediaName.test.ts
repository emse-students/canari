import { neutralMediaName } from './neutralMediaName';

describe('neutralMediaName', () => {
  it('names a re-encoded file by what it is, never by the capture time it came with', () => {
    expect(neutralMediaName('image/jpeg')).toBe('photo.jpg');
    expect(neutralMediaName('image/webp')).toBe('photo.webp');
    expect(neutralMediaName('image/png')).toBe('photo.png');
    expect(neutralMediaName('image/gif')).toBe('photo.gif');
    expect(neutralMediaName('video/mp4; codecs="avc1.64001f, mp4a.40.2"')).toBe('video.mp4');
  });
});
