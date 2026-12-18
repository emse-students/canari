import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENDA_CELL_MIN_WIDTH, AGENDA_COLUMN_MIN_WIDTH } from '$lib/utils/viewport';
import { agendaShape } from './agendaShape';

/** A matchMedia that evaluates the min-width / max-width queries against a stated width. */
function stubWidth(width: number) {
  vi.stubGlobal('window', {
    matchMedia: (query: string) => ({
      matches: query.split(',').some((part) => {
        const min = /min-width:\s*([\d.]+)px/.exec(part);
        const max = /max-width:\s*([\d.]+)px/.exec(part);
        return (min ? width >= Number(min[1]) : true) && (max ? width <= Number(max[1]) : true);
      }),
    }),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('the shape of the agenda page', () => {
  it('is the phone below 768px, whatever else', () => {
    stubWidth(390);
    expect(agendaShape()).toBe('phone');
    stubWidth(767);
    expect(agendaShape()).toBe('phone');
  });

  it('is a drawer from 768px up to the column width, exclusive', () => {
    stubWidth(768);
    expect(agendaShape()).toBe('drawer');
    stubWidth(1024);
    expect(agendaShape()).toBe('drawer');
    stubWidth(AGENDA_COLUMN_MIN_WIDTH - 1);
    expect(agendaShape()).toBe('drawer');
  });

  it('is the column from the column width up', () => {
    stubWidth(AGENDA_COLUMN_MIN_WIDTH);
    expect(agendaShape()).toBe('column');
    stubWidth(1440);
    expect(agendaShape()).toBe('column');
  });

  it('keeps the drawer breakpoint where seven cells of the floor still fit beside the rail', () => {
    expect(AGENDA_COLUMN_MIN_WIDTH).toBe(1240);
    expect(AGENDA_CELL_MIN_WIDTH).toBe(124);
    // The month alone needs 868px; the column, gutters and rail need the rest of 1240.
    expect(7 * AGENDA_CELL_MIN_WIDTH).toBeLessThan(AGENDA_COLUMN_MIN_WIDTH - 320);
  });
});
