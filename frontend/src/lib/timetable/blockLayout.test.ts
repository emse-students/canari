import { describe, expect, it } from 'vitest';
import { blockLayout } from './blockLayout';

describe('what a block shows for its height', () => {
  it('a short block keeps one title line and nothing else', () => {
    // 20 minutes at 3.5 rem an hour is the shortest block drawn.
    expect(blockLayout((20 / 60) * 3.5, true)).toEqual({
      titleLines: 1,
      showMeta: false,
      showTeacher: false,
    });
  });

  it('a one-hour block takes a two-line title room and the time line', () => {
    expect(blockLayout(3.5, false)).toEqual({ titleLines: 2, showMeta: true, showTeacher: false });
  });

  it('a tall block wraps the title over every line left, then shows room and teacher', () => {
    // Two hours: 7 rem, 6 text lines.
    expect(blockLayout(7, true)).toEqual({ titleLines: 4, showMeta: true, showTeacher: true });
    // No teacher in the link: the line goes to the title.
    expect(blockLayout(7, false)).toEqual({ titleLines: 5, showMeta: true, showTeacher: false });
  });

  it('counts lines at the reader type scale', () => {
    // At 1.25 a line is 1.25 rem: 7 rem holds 5 lines, not 6.
    expect(blockLayout(7, true, 1.25)).toEqual({
      titleLines: 3,
      showMeta: true,
      showTeacher: true,
    });
  });
});
