import { reencodedMediaName } from './reencodedMediaName';

describe('reencodedMediaName', () => {
  it('keeps the stem and takes the extension of the new type', () => {
    expect(reencodedMediaName('IMG_1234.HEIC', 'image/webp')).toBe('IMG_1234.webp');
    expect(reencodedMediaName('soiree.mov', 'video/mp4; codecs="avc1.64001f, mp4a.40.2"')).toBe(
      'soiree.mp4'
    );
    expect(reencodedMediaName('a.png', 'image/jpeg')).toBe('a.jpg');
    expect(reencodedMediaName('a.jpg', 'image/png')).toBe('a.png');
    expect(reencodedMediaName('a.jpeg', 'image/gif')).toBe('a.gif');
  });

  it('keeps a camera name that carries the capture date', () => {
    expect(reencodedMediaName('IMG_20261129_143012.jpg', 'image/webp')).toBe(
      'IMG_20261129_143012.webp'
    );
  });

  it('handles no extension, several dots and a leading dot', () => {
    expect(reencodedMediaName('holiday', 'image/webp')).toBe('holiday.webp');
    expect(reencodedMediaName('a.b.c.jpg', 'image/webp')).toBe('a.b.c.webp');
    expect(reencodedMediaName('.jpg', 'image/webp')).toBe('.jpg.webp');
  });

  it('falls back to photo or video for an empty name only', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    expect(reencodedMediaName('', 'image/webp')).toBe('photo.webp');
    expect(reencodedMediaName('   ', 'video/mp4')).toBe('video.mp4');
    expect(debug).toHaveBeenCalledTimes(2);
    debug.mockRestore();
  });
});
