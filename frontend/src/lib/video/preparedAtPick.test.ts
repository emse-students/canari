import { describe, expect, it } from 'vitest';
import { preparedAtPick, rememberPreparedAtPick } from './preparedAtPick';

const out = () => new File([new Uint8Array(4)], 'v.mp4', { type: 'video/mp4' });

describe('preparedAtPick', () => {
  it('is a hit for the very file the picker handed back', () => {
    const file = out();
    rememberPreparedAtPick({ file }, 50);
    expect(preparedAtPick(file, 50)?.file).toBe(file);
  });

  it('a clone of that file is NOT a hit: the entry belongs to the object, never to its bytes', () => {
    const file = out();
    rememberPreparedAtPick({ file }, 50);
    const clone = new File([file], file.name, { type: file.type });
    expect(preparedAtPick(clone, 50)).toBeUndefined();
  });

  it('counts only when the encode budget fits the asker', () => {
    const file = out();
    rememberPreparedAtPick({ file }, 50);
    expect(preparedAtPick(file, 60)).toBeDefined();
    expect(preparedAtPick(file, 50)).toBeDefined();
    expect(preparedAtPick(file, 40)).toBeUndefined();
  });

  it('an encode with no byte budget fits only an asker with none', () => {
    const file = out();
    rememberPreparedAtPick({ file }, undefined);
    expect(preparedAtPick(file, undefined)).toBeDefined();
    expect(preparedAtPick(file, 50)).toBeUndefined();
  });
});
